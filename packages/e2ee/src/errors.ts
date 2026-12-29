export type E2eeErrorCode =
  /** An argument of the wrong size or shape: a bug in the caller. */
  | 'invalid_input'
  /** A format newer than this code (`v` is not 1). */
  | 'unsupported_version'
  /** A recovery key with a typo, or not one at all. */
  | 'recovery_key_invalid'
  /** A well-formed recovery key that does not open the bundle. */
  | 'recovery_key_wrong'
  | 'record_invalid'
  /** A chat key envelope that is malformed, forged or for other people. */
  | 'envelope_invalid'
  /** What a group's owner or member signed: malformed, forged or for others. */
  | 'group_invalid'
  /** A chat key wrapped to keys this device no longer has (a reset). */
  | 'wrong_key_version'
  | 'decrypt_failed'
  | 'message_too_long'
  /** A kind of message newer than this code (`type` is not `text`). */
  | 'unsupported_type'
  | 'file_corrupt'
  | 'file_too_large';

/** What every function here throws: `code` says which refusal it is. */
export class E2eeError extends Error {
  readonly code: E2eeErrorCode;

  constructor(code: E2eeErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'E2eeError';
    this.code = code;
  }
}
