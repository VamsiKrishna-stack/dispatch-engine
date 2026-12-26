import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { SignJWT, jwtVerify } from 'jose';
import { getAdminRegistrationKey, getJwtExpiresIn, getJwtSecret } from '../config/env.js';
import { AppError } from '../middleware/error.middleware.js';
import type { LoginInput, RegisterInput } from '../schemas/auth.schemas.js';
import { ROLES } from '../types/auth.types.js';
import type { AuthUser, PublicUser, Role, UserRecord } from '../types/auth.types.js';

const scrypt = promisify(scryptCallback);
const KEY_LENGTH = 64;
const ISSUER = 'dispatch-engine';
const AUDIENCE = 'dispatch-engine-api';

// Temporary in-memory store until a database is introduced.
const usersByEmail = new Map<string, UserRecord>();
let dummyHash: Promise<string> | undefined;

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = (await scrypt(password, salt, KEY_LENGTH)) as Buffer;
  return `scrypt:${salt}:${derived.toString('hex')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, hash] = stored.split(':');
  if (scheme !== 'scrypt' || !salt || !hash) return false;

  const expected = Buffer.from(hash, 'hex');
  const actual = (await scrypt(password, salt, expected.length)) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

async function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(32).toString('hex'));
  return dummyHash;
}

function toAuthUser(record: UserRecord): AuthUser {
  return {
    id: record.id,
    role: record.role,
    name: record.name,
    email: record.email,
  };
}

function toPublicUser({ passwordHash: _passwordHash, ...user }: UserRecord): PublicUser {
  return user;
}

function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

async function signToken(user: AuthUser): Promise<string> {
  return new SignJWT({ role: user.role, name: user.name, email: user.email })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(getJwtExpiresIn())
    .sign(getJwtSecret());
}

export async function createEvalActor(role: 'rider' | 'restaurant' | 'customer', index: number): Promise<{ id: string; token: string }> {
  const id = randomUUID();
  const name = `Eval ${role} ${index + 1}`;
  const email = `eval-${role}-${id}@dispatch.test`;
  const record: UserRecord = {
    id,
    role,
    name,
    email,
    passwordHash: `scrypt:${randomBytes(16).toString('hex')}:${randomBytes(32).toString('hex')}`,
    createdAt: new Date().toISOString(),
  };

  usersByEmail.set(email, record);

  const user = toAuthUser(record);
  return { id, token: await signToken(user) };
}

export async function verifyToken(token: string): Promise<AuthUser> {
  const { payload } = await jwtVerify(token, getJwtSecret(), {
    issuer: ISSUER,
    audience: AUDIENCE,
  });

  if (
    !payload.sub ||
    !isRole(payload.role) ||
    typeof payload.name !== 'string' ||
    typeof payload.email !== 'string'
  ) {
    throw new Error('Invalid token payload');
  }

  return {
    id: payload.sub,
    role: payload.role,
    name: payload.name,
    email: payload.email,
  };
}

export async function registerUser(
  input: RegisterInput,
): Promise<{ user: PublicUser; token: string }> {
  if (usersByEmail.has(input.email)) {
    throw new AppError(409, 'An account with this email already exists', 'CONFLICT');
  }

  if (input.role === 'admin') {
    const adminKey = getAdminRegistrationKey();
    if (!adminKey || input.adminKey !== adminKey) {
      throw new AppError(403, 'Admin registration is not permitted', 'FORBIDDEN');
    }
  }

  const record: UserRecord = {
    id: randomUUID(),
    role: input.role,
    name: input.name,
    email: input.email,
    passwordHash: await hashPassword(input.password),
    createdAt: new Date().toISOString(),
  };

  switch (input.role) {
    case 'customer':
      if (input.phone) record.phone = input.phone;
      break;
    case 'restaurant':
      record.restaurantName = input.restaurantName;
      if (input.phone) record.phone = input.phone;
      break;
    case 'rider':
      record.phone = input.phone;
      record.vehicleNumber = input.vehicleNumber;
      break;
    case 'admin':
      break;
  }

  usersByEmail.set(record.email, record);

  return {
    user: toPublicUser(record),
    token: await signToken(toAuthUser(record)),
  };
}

export async function loginUser(
  input: LoginInput,
): Promise<{ user: PublicUser; token: string }> {
  const record = usersByEmail.get(input.email);
  const validPassword = await verifyPassword(
    input.password,
    record?.passwordHash ?? (await getDummyHash()),
  );

  if (!record || !validPassword || (input.role && record.role !== input.role)) {
    throw new AppError(401, 'Invalid email or password', 'UNAUTHORIZED');
  }

  return {
    user: toPublicUser(record),
    token: await signToken(toAuthUser(record)),
  };
}
