# TENANT-04: add and disable accounts (AUTH-01)

Today an account is added by editing the database (`docs/auth.md`, "User linking").

1. Admin routes to add an account by email and to disable one (disabling revokes sessions and keys). No
   delete.
2. The first hosted sign-in links the account, as it does now.
3. Tests: add, sign-in link, disable; a non-admin is refused.

**Done when:** tests pass, and after a deploy an added account signs in.
