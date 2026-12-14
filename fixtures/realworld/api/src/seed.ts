/** The accounts the shop starts with (the database is in memory, so it is seeded at every start). */
import { hashPassword } from './auth.ts';
import type { Database } from './db.ts';

export interface SeedUser {
  email: string;
  name: string;
  password: string;
}

/**
 * Demo accounts for development and end-to-end tests. Their customer ids follow the order here:
 * cus_0001, cus_0002, cus_0003.
 */
export const DEMO_USERS: readonly SeedUser[] = [
  { email: 'alice@example.com', name: 'Alice Arai', password: 'wonderland' },
  { email: 'bob@example.com', name: 'Bob Brooks', password: 'builder123' },
  { email: 'chika@example.com', name: 'Chika Castillo', password: 'origami' },
];

/** Inserts `users` with freshly hashed passwords (hashed in parallel on the libuv pool). */
export async function seedUsers(db: Database, users: readonly SeedUser[] = DEMO_USERS): Promise<void> {
  const hashes = await Promise.all(users.map((u) => hashPassword(u.password)));
  users.forEach((u, i) => db.insertUser({ email: u.email, name: u.name, passwordHash: hashes[i] }));
}
