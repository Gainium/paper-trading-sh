---
bump: patch
section: Fixed
---
- Paper futures: a leverage change is no longer refused by a leverage lock left behind after the position closed; the lock is now checked against the open positions on the symbol before refusing.
