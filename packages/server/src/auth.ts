import express, { Request } from 'express';
import crypto from 'crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticatorTransportFuture,
} from '@simplewebauthn/server';
import type { FeatureDefaults, LoginMethod, Me, SpaceMode } from '@kladde/shared';
import type { AvatarStore } from './AvatarStore.js';
import { AccountError, UserRecord, UserStore, checkPassword, hashPassword } from './UserStore.js';
import { AuditLog } from './security/AuditLog.js';
import { SESSION_COOKIE, deviceName, handle, rateLimit, readCookie, requireUser, setSessionCookie } from './http.js';
import { GITLAB, GitLabConfig, SignupMethod, authProviders, gitlabRouter } from './gitlabAuth.js';

const FLOW_MAX_AGE_MS = 5 * 60 * 1000;
/** Wrong passwords per account, from whatever IP: guessing from many addresses is braked too */
const ACCOUNT_FAILS_MAX = 10;
const ACCOUNT_FAILS_WINDOW_MS = 15 * 60 * 1000;
const RP_NAME = 'Kladde';

type Flow =
  | { kind: 'register'; challenge: string; origin: string; rpID: string; userId: string; username: string; invite: string | null; at: number }
  | { kind: 'link'; challenge: string; origin: string; rpID: string; userId: string; code: string; at: number }
  | { kind: 'add'; challenge: string; origin: string; rpID: string; userId: string; at: number }
  | { kind: 'login'; challenge: string; origin: string; rpID: string; at: number };

export interface AuthOptions {
  users: UserStore;
  audit: AuditLog;
  /** PUBLIC_URL: fixes the passkey domain; otherwise the (already checked) Origin of the request is used */
  publicUrl: string | null;
  secureCookies: boolean;
  devLogin: boolean;
  /** APP_TITLE: the name passkey prompts show (default Kladde) */
  appName?: string;
  /** The server transcribes voice notes (shown to the client in /auth/me) */
  transcription?: boolean;
  /** Online mode (`KLADDE_MODE=online`, shown to the client in /auth/me) */
  online?: boolean;
  /** Per-user effective mode resolver (account + group spaces) */
  spaceModeFor?: (userId: string) => { online: boolean; ownOnline: boolean; onlineMode: SpaceMode | null; defaultOnline: boolean };
  /** Server-configured default feature overrides (`DEFAULT_FEATURES`) */
  defaultFeatures?: FeatureDefaults;
  /** Only with plugins in the build: the ids of the plugins a person may use */
  pluginsFor?: (userId: string) => string[];
  /** Profile pictures (used by GitLab sign-in to adopt the GitLab avatar when none is set) */
  avatars?: AvatarStore;
  /** "Sign in with GitLab", null/undefined = off */
  gitlab?: GitLabConfig | null;
  /** Replaces fetch for the GitLab token/user lookups (tests) */
  gitlabFetch?: typeof fetch;
  /** Methods that create accounts without an invite (SIGNUP_WITHOUT_INVITE); GitLab reads its own config */
  openSignup?: ReadonlySet<SignupMethod>;
  /** Sign-in methods the server offers (LOGIN_METHODS); default all */
  loginMethods?: ReadonlySet<LoginMethod>;
  onRegistered?: (user: UserRecord, inviteNote: string) => void;
  onSignedIn?: (userId: string) => void;
}

export function authRouter(opts: AuthOptions): express.Router {
  const { users, audit } = opts;
  const router = express.Router();
  const flows = new Map<string, Flow>();
  const limit = rateLimit(40, 60_000);
  const passwordLimit = rateLimit(10, 60_000);
  const openSignup = opts.openSignup ?? new Set<SignupMethod>();
  const methods: ReadonlySet<LoginMethod> = opts.loginMethods ?? new Set<LoginMethod>(['passkey', 'password', 'gitlab']);
  const restricted = !methods.has('passkey') || !methods.has('password') || (!!opts.gitlab && !methods.has('gitlab'));
  const gitlab = methods.has('gitlab') ? (opts.gitlab ?? null) : null;
  /** Refuses routes of a sign-in method the server switched off (LOGIN_METHODS) */
  const offered =
    (method: LoginMethod): express.RequestHandler =>
    (_req, res, next) => {
      if (methods.has(method)) return next();
      res.status(403).json({ error: 'Diese Anmeldeart ist auf diesem Server abgeschaltet.', code: 'login_method_off' });
    };
  const passkeysOn = offered('passkey');
  const passwordsOn = offered('password');
  /** The checked invite code, or null when this method may sign up without one and none was given */
  const inviteFor = (method: SignupMethod, code: unknown): string | null =>
    openSignup.has(method) && (code === undefined || code === null || code === '') ? null : users.checkInvite(code);
  const inviteNote = (user: UserRecord) => users.listInvites().find((i) => i.usedBy === user.username)?.note ?? '';
  const accountFails = new Map<string, { count: number; reset: number }>();
  const accountLocked = (name: string) => {
    const entry = accountFails.get(name);
    return !!entry && entry.reset > Date.now() && entry.count >= ACCOUNT_FAILS_MAX;
  };
  const accountFailed = (name: string) => {
    const now = Date.now();
    const entry = accountFails.get(name);
    if (!entry || entry.reset < now) accountFails.set(name, { count: 1, reset: now + ACCOUNT_FAILS_WINDOW_MS });
    else entry.count++;
    if (accountFails.size > 10_000) for (const [k, v] of accountFails) if (v.reset < now) accountFails.delete(k);
  };

  const relyingParty = (req: Request) => {
    const origin = opts.publicUrl ? new URL(opts.publicUrl).origin : (req.headers.origin ?? `${req.protocol}://${req.headers.host}`);
    return { origin, rpID: new URL(origin).hostname };
  };

  const startFlow = (flow: Flow) => {
    const now = Date.now();
    for (const [id, f] of flows) if (f.at < now - FLOW_MAX_AGE_MS) flows.delete(id);
    const id = crypto.randomBytes(16).toString('base64url');
    flows.set(id, flow);
    return id;
  };

  const takeFlow = <K extends Flow['kind']>(id: unknown, kind: K): Extract<Flow, { kind: K }> => {
    const flow = typeof id === 'string' ? flows.get(id) : undefined;
    if (typeof id === 'string') flows.delete(id);
    if (!flow || flow.kind !== kind || flow.at < Date.now() - FLOW_MAX_AGE_MS) throw new AccountError('Die Anfrage ist abgelaufen, bitte noch einmal.', 400);
    return flow as Extract<Flow, { kind: K }>;
  };

  const registrationOptions = (req: Request, user: { id: string; username: string }, exclude: { id: string; transports: string[] }[]) => {
    const { rpID } = relyingParty(req);
    return generateRegistrationOptions({
      rpName: opts.appName || RP_NAME,
      rpID,
      userName: user.username,
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      excludeCredentials: exclude.map((c) => ({ id: c.id, transports: c.transports as AuthenticatorTransportFuture[] })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
    });
  };

  /** Verifies a new passkey and stores it for `userId` */
  const finishRegistration = async (req: Request, flow: { challenge: string; origin: string; rpID: string }, userId: string) => {
    const result = await verifyRegistrationResponse({
      response: req.body?.response,
      expectedChallenge: flow.challenge,
      expectedOrigin: flow.origin,
      expectedRPID: flow.rpID,
      requireUserVerification: false,
    }).catch((err) => {
      throw new AccountError(`Passkey konnte nicht geprüft werden: ${err.message}`);
    });
    if (!result.verified || !result.registrationInfo) throw new AccountError('Passkey konnte nicht geprüft werden.');
    const { credential } = result.registrationInfo;
    return {
      id: credential.id,
      userId,
      publicKey: credential.publicKey,
      counter: credential.counter,
      transports: credential.transports ?? [],
      name: deviceName(req.headers['user-agent']),
      createdAt: Date.now(),
    };
  };

  /**
   * Secure cookies over HTTPS and for the public domain; a plain-HTTP request to another host
   * (home network by IP, password login) would never get a Secure cookie back from the browser
   */
  const publicHost = opts.publicUrl ? new URL(opts.publicUrl).hostname.toLowerCase() : null;
  const secureFor = (req: Request) => opts.secureCookies && (req.protocol === 'https' || req.hostname?.toLowerCase() === publicHost);

  /** New session cookie and audit entry; the caller sends the response */
  const startSession = (req: Request, res: express.Response, user: UserRecord, event: 'login' | 'register') => {
    setSessionCookie(res, users.createSession(user.id), secureFor(req));
    audit.record(event, { userId: user.id, username: user.username, ip: req.ip });
    if (opts.onSignedIn) setImmediate(() => opts.onSignedIn!(user.id));
  };

  const signIn = (req: Request, res: express.Response, user: UserRecord, event: 'login' | 'register') => {
    startSession(req, res, user, event);
    res.json(me(user));
  };

  const me = (record: UserRecord): Me => {
    // Read again: the request's record is from before a password or passkey change
    const user = users.getUser(record.id) ?? record;
    const mode = opts.spaceModeFor?.(user.id) ?? {
      online: !!opts.online,
      ownOnline: !!opts.online,
      onlineMode: user.onlineMode,
      defaultOnline: !!opts.online,
    };
    return {
      id: user.id,
      username: user.username,
      createdAt: user.createdAt,
      passkeys: users.credentialsOf(user.id).map((c) => ({ id: c.id, name: c.name, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt })),
      hasPassword: user.hasPassword,
      isAdmin: user.isAdmin,
      avatarUrl: user.avatarUrl,
      displayName: user.displayName,
        accent: user.accent,
      externalLogins: users.externalLoginsOf(user.id),
      ...(restricted ? { loginMethods: [...methods] } : {}),
      transcription: !!opts.transcription,
      ...(mode.online ? { online: true } : {}),
      ownOnline: mode.ownOnline,
      onlineMode: mode.onlineMode,
      defaultOnline: mode.defaultOnline,
      ...(opts.defaultFeatures && Object.keys(opts.defaultFeatures).length ? { defaultFeatures: opts.defaultFeatures } : {}),
      ...(opts.pluginsFor ? { plugins: opts.pluginsFor(user.id) } : {}),
    };
  };

  // ---------------------------------------------------------------- register (with an invite unless open)

  router.post(
    '/register/options',
    passkeysOn,
    limit,
    handle(async (req, res) => {
      const invite = inviteFor('passkey', req.body?.inviteCode);
      const username = users.checkNewUsername(req.body?.username);
      const userId = crypto.randomUUID();
      const options = await registrationOptions(req, { id: userId, username }, []);
      const flowId = startFlow({ kind: 'register', challenge: options.challenge, ...relyingParty(req), userId, username, invite, at: Date.now() });
      res.json({ flowId, options });
    })
  );

  router.post(
    '/register/verify',
    passkeysOn,
    limit,
    handle(async (req, res) => {
      const flow = takeFlow(req.body?.flowId, 'register');
      const credential = await finishRegistration(req, flow, flow.userId);
      // Checked again: the invite or the name may have been taken during the ceremony
      if (flow.invite) users.checkInvite(flow.invite);
      users.checkNewUsername(flow.username);
      const user = users.createUser(flow.username);
      users.addCredential({ ...credential, userId: user.id });
      if (flow.invite) users.useInvite(flow.invite, user.id);
      opts.onRegistered?.(user, flow.invite ? inviteNote(user) : '');
      signIn(req, res, user, 'register');
    })
  );

  // ---------------------------------------------------------------- login (usernameless, discoverable passkeys)

  router.post(
    '/login/options',
    passkeysOn,
    limit,
    handle(async (req, res) => {
      const { rpID, origin } = relyingParty(req);
      const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred', allowCredentials: [] });
      res.json({ flowId: startFlow({ kind: 'login', challenge: options.challenge, rpID, origin, at: Date.now() }), options });
    })
  );

  router.post(
    '/login/verify',
    passkeysOn,
    limit,
    handle(async (req, res) => {
      const flow = takeFlow(req.body?.flowId, 'login');
      const credentialId = req.body?.response?.id;
      const stored = typeof credentialId === 'string' ? users.getCredential(credentialId) : null;
      const user = stored ? users.getUser(stored.userId) : null;
      if (!stored || !user) {
        audit.record('login_failed', { ip: req.ip, detail: 'unknown passkey' });
        throw new AccountError('Dieser Passkey ist hier nicht bekannt.', 401);
      }
      if (user.bannedAt) {
        audit.record('login_blocked', { userId: user.id, username: user.username, ip: req.ip });
        throw new AccountError('Dieses Konto ist gesperrt.', 403);
      }
      const result = await verifyAuthenticationResponse({
        response: req.body.response,
        expectedChallenge: flow.challenge,
        expectedOrigin: flow.origin,
        expectedRPID: flow.rpID,
        credential: { id: stored.id, publicKey: stored.publicKey as Uint8Array<ArrayBuffer>, counter: stored.counter, transports: stored.transports as AuthenticatorTransportFuture[] },
        requireUserVerification: false,
      }).catch(() => ({ verified: false as const, authenticationInfo: undefined }));
      if (!result.verified || !result.authenticationInfo) {
        audit.record('login_failed', { userId: user.id, username: user.username, ip: req.ip });
        throw new AccountError('Anmeldung fehlgeschlagen.', 401);
      }
      users.touchCredential(stored.id, result.authenticationInfo.newCounter);
      signIn(req, res, user, 'login');
    })
  );

  // ---------------------------------------------------------------- username + password (works without HTTPS)

  router.post(
    '/password/register',
    passwordsOn,
    passwordLimit,
    handle(async (req, res) => {
      const invite = inviteFor('password', req.body?.inviteCode);
      const username = users.checkNewUsername(req.body?.username);
      const hash = await hashPassword(checkPassword(req.body?.password));
      // Checked again after the (slow) hash: no await from here on, so the invite cannot be used twice
      if (invite) users.checkInvite(invite);
      users.checkNewUsername(username);
      const user = users.createUser(username);
      users.setPasswordHash(user.id, hash);
      if (invite) users.useInvite(invite, user.id);
      opts.onRegistered?.(user, invite ? inviteNote(user) : '');
      signIn(req, res, user, 'register');
    })
  );

  router.post(
    '/password/login',
    passwordsOn,
    passwordLimit,
    handle(async (req, res) => {
      const name = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase().slice(0, 64) : '';
      if (accountLocked(name)) {
        audit.record('login_blocked', { username: name, ip: req.ip, detail: 'too many wrong passwords' });
        throw new AccountError('Zu viele falsche Passwörter – bitte in 15 Minuten noch einmal.', 429);
      }
      const user = await users.checkLogin(req.body?.username, req.body?.password);
      if (!user) {
        accountFailed(name);
        audit.record('login_failed', { username: name, ip: req.ip, detail: 'password' });
        throw new AccountError('Benutzername oder Passwort stimmt nicht.', 401);
      }
      if (user.bannedAt) {
        audit.record('login_blocked', { userId: user.id, username: user.username, ip: req.ip });
        throw new AccountError('Dieses Konto ist gesperrt.', 403);
      }
      accountFails.delete(name);
      signIn(req, res, user, 'login');
    })
  );

  // ---------------------------------------------------------------- new device via one-time code

  router.post(
    '/link/options',
    passkeysOn,
    limit,
    handle(async (req, res) => {
      const user = users.userForDeviceLink(req.body?.code);
      const options = await registrationOptions(req, user, users.credentialsOf(user.id));
      const flowId = startFlow({ kind: 'link', challenge: options.challenge, ...relyingParty(req), userId: user.id, code: String(req.body.code), at: Date.now() });
      res.json({ flowId, options, username: user.username });
    })
  );

  router.post(
    '/link/verify',
    passkeysOn,
    limit,
    handle(async (req, res) => {
      const flow = takeFlow(req.body?.flowId, 'link');
      const user = users.userForDeviceLink(flow.code);
      users.addCredential(await finishRegistration(req, flow, user.id));
      users.useDeviceLink(flow.code);
      signIn(req, res, user, 'login');
    })
  );

  // ---------------------------------------------------------------- signed in

  const authed = requireUser(users);

  router.get('/me', authed, (req, res) => res.json(me(req.user!)));

  router.post('/logout', (req, res) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) users.deleteSession(token);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  /** Sets or changes the password; changing needs the current one, other devices are signed out */
  router.post(
    '/password',
    authed,
    passwordsOn,
    passwordLimit,
    handle(async (req, res) => {
      const user = req.user!;
      if (user.hasPassword && !(await users.verifyUserPassword(user.id, req.body?.currentPassword))) {
        audit.record('login_failed', { userId: user.id, username: user.username, ip: req.ip, detail: 'password change' });
        throw new AccountError('Das aktuelle Passwort stimmt nicht.', 403);
      }
      await users.setPassword(user.id, req.body?.newPassword);
      users.deleteSessionsOf(user.id, readCookie(req, SESSION_COOKIE));
      audit.record('password_changed', { userId: user.id, username: user.username, ip: req.ip });
      res.json(me(user));
    })
  );

  router.delete(
    '/password',
    authed,
    handle((req, res) => {
      users.removePassword(req.user!.id);
      audit.record('password_changed', { userId: req.user!.id, username: req.user!.username, ip: req.ip, detail: 'removed' });
      res.json(me(req.user!));
    })
  );

  router.post('/device-link', authed, passkeysOn, (req, res) => res.json(users.createDeviceLink(req.user!.id)));

  router.post(
    '/passkeys/options',
    passkeysOn,
    authed,
    handle(async (req, res) => {
      const user = req.user!;
      const options = await registrationOptions(req, user, users.credentialsOf(user.id));
      res.json({ flowId: startFlow({ kind: 'add', challenge: options.challenge, ...relyingParty(req), userId: user.id, at: Date.now() }), options });
    })
  );

  router.post(
    '/passkeys/verify',
    passkeysOn,
    authed,
    handle(async (req, res) => {
      const flow = takeFlow(req.body?.flowId, 'add');
      if (flow.userId !== req.user!.id) throw new AccountError('Falsches Konto', 403);
      users.addCredential(await finishRegistration(req, flow, flow.userId));
      res.json(me(req.user!));
    })
  );

  router.delete(
    '/passkeys/:id',
    authed,
    handle((req, res) => {
      users.deleteCredential(req.user!.id, String(req.params.id));
      res.json(me(req.user!));
    })
  );

  // ---------------------------------------------------------------- GitLab (OAuth)

  router.get('/providers', (_req, res) => res.json(authProviders(opts.gitlab ?? null, openSignup, methods)));

  router.delete(
    '/gitlab',
    limit,
    authed,
    handle((req, res) => {
      // With GitLab as the only way in, unlinking would lock the account out
      if (methods.size === 1 && methods.has('gitlab')) throw new AccountError('Auf diesem Server meldest du dich nur mit GitLab an; die Verknüpfung bleibt.', 403);
      if (users.unlinkExternal(req.user!.id, GITLAB)) {
        audit.record('external_unlinked', { userId: req.user!.id, username: req.user!.username, ip: req.ip, detail: 'gitlab' });
      }
      res.json(me(req.user!));
    })
  );

  if (gitlab) {
    router.use(
      '/gitlab',
      gitlabRouter({
        users,
        audit,
        config: gitlab,
        publicUrl: opts.publicUrl,
        secureFor,
        avatars: opts.avatars,
        fetchImpl: opts.gitlabFetch,
        onSignedIn: (req, res, user, event) => {
          startSession(req, res, user, event);
          if (event === 'register') opts.onRegistered?.(user, inviteNote(user));
        },
      })
    );
  }

  // ---------------------------------------------------------------- local development only

  if (opts.devLogin) {
    router.post('/dev-login', (req, res) => {
      const user = users.findByUsername('dev') ?? users.createUser('dev');
      signIn(req, res, user, 'login');
    });
  }

  return router;
}
