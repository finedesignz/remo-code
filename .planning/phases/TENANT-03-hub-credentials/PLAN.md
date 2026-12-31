# TENANT-03: hub-held credentials act per account (ISO-03)

The hub holds its own deploy and notification credentials. Written for one account, some features use them for
whoever is signed in.

1. List every use of a hub-held credential that an account can trigger.
2. Give each one a permission check (operator accounts only, until accounts carry their own credentials).
3. Test each as a second, non-operator account.

**Done when:** a second account cannot cause any action with a hub-held credential.
