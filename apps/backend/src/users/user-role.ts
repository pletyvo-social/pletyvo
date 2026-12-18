/** `admin`: one of this server's administrators (the Moderation page). */
export const USER_ROLES = ['user', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];
