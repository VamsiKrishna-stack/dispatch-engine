export const ROLES = ['customer', 'restaurant', 'rider', 'admin'] as const;

export type Role = (typeof ROLES)[number];

export interface AuthUser {
  id: string;
  role: Role;
  name: string;
  email: string;
}

export interface PublicUser extends AuthUser {
  phone?: string;
  restaurantName?: string;
  vehicleNumber?: string;
  createdAt: string;
}

export interface UserRecord extends PublicUser {
  passwordHash: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}
