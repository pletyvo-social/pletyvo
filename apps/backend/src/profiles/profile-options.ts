/**
 * The closed sets a profile chooses from. Each list is mirrored by a CHECK
 * in the database: adding a value takes a migration that widens it, and
 * removing one takes a migration that moves existing rows off it first.
 */

/** Cover colours from the «Затишок» palette (the web app's swatches). */
export const ACCENTS = ['sand', 'oak', 'grey_wood', 'beige'] as const;
export type Accent = (typeof ACCENTS)[number];

export const COVER_PATTERNS = ['weave', 'stripes', 'none'] as const;
export type CoverPattern = (typeof COVER_PATTERNS)[number];

/** Blocks of the profile page the owner can reorder or leave out. */
export const PROFILE_SECTIONS = [
  'about',
  'links',
  'groups',
  'music',
  'quote',
  'wall',
] as const;
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];

export interface ProfileLayout {
  /** Shown in this order; a section not listed is hidden. */
  sections: ProfileSection[];
}

/** Who sees the birthday. */
export const BIRTH_DATE_VISIBILITIES = [
  'only_me',
  'signed_in',
  'everyone',
] as const;
export type BirthDateVisibility = (typeof BIRTH_DATE_VISIBILITIES)[number];

/**
 * Who sees the profile and wall: everyone, people signed in here, or the
 * person's friends alone. Friends on other servers see it whichever it is.
 */
export const PROFILE_VISIBILITIES = [
  'everyone',
  'signed_in',
  'friends',
] as const;
export type ProfileVisibility = (typeof PROFILE_VISIBILITIES)[number];

/**
 * Who may post on the wall: its owner only, anyone signed in (owner
 * included), or nobody at all, the owner neither. `followers` comes later.
 */
export const WALL_POLICIES = [
  'owner_only',
  'signed_in',
  'nobody_else',
] as const;
export type WallPolicy = (typeof WALL_POLICIES)[number];

/** Whether someone may post on a person's wall, by the owner's `wallPolicy`. */
export function canPostOnWall(policy: WallPolicy, isOwner: boolean): boolean {
  switch (policy) {
    case 'nobody_else':
      return false;
    case 'owner_only':
      return isOwner;
    case 'signed_in':
      return true;
  }
}

export interface ProfileLink {
  label: string;
  url: string;
}

export const MAX_PROFILE_LINKS = 4;

/** Favourite music, as the person writes it. */
export const MAX_MUSIC_LENGTH = 500;

/** A favourite quote. */
export const MAX_QUOTE_LENGTH = 300;
/** The longest bio, local or kept from another server. */
export const MAX_SUMMARY_LENGTH = 2000;
