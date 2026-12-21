import { HttpStatus, Injectable } from '@nestjs/common';
import argon2 from 'argon2';
import { AppError, ErrorCode } from '../common/errors/app-error.js';

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 200;

/** Returns the reason a password is not acceptable, or null when it is. */
export function passwordProblem(
  password: string,
  username: string,
): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return 'too_short';
  if (password.length > PASSWORD_MAX_LENGTH) return 'too_long';
  if (password.trim().toLowerCase() === username.trim().toLowerCase())
    return 'same_as_username';
  return null;
}

@Injectable()
export class PasswordService {
  /** A real hash to verify against when the username does not exist, so timing reveals nothing. */
  private dummyHash?: Promise<string>;

  hash(password: string) {
    return argon2.hash(password, { type: argon2.argon2id });
  }

  async verify(hash: string, password: string) {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  async verifyAgainstDummy(password: string) {
    this.dummyHash ??= this.hash('dummy-password-for-timing');
    await this.verify(await this.dummyHash, password);
    return false;
  }

  /** Throws WEAK_PASSWORD with the reason when the password breaks the rule. */
  assertAcceptable(password: string, username: string) {
    const problem = passwordProblem(password, username);
    if (problem) {
      throw new AppError(
        ErrorCode.WEAK_PASSWORD,
        HttpStatus.BAD_REQUEST,
        'Password not accepted',
        {
          reason: problem,
          minLength: PASSWORD_MIN_LENGTH,
        },
      );
    }
  }
}
