from uuid import UUID

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

from app.modules.accounts.contracts import CredentialAccounts

password_hasher = PasswordHasher()
_dummy_hash = password_hasher.hash("dummy-" + __import__("secrets").token_urlsafe(32))


def hash_password(password: str) -> str:
    return password_hasher.hash(password)


class LocalIdentityVerifier:
    def __init__(self, accounts: CredentialAccounts):
        self.accounts = accounts

    def verify(self, username: str, password: str) -> UUID | None:
        # Acquire account before session locks, consistent with revocation/status writes.
        user = self.accounts.find_credentials(username)
        stored_hash = user.password_hash if user else _dummy_hash
        try:
            matches = password_hasher.verify(stored_hash, password)
        except (VerificationError, InvalidHashError):
            return None
        if not matches or user is None or not user.active:
            return None
        if password_hasher.check_needs_rehash(stored_hash):
            self.accounts.replace_password_hash(user.user_id, hash_password(password))
        return user.user_id
