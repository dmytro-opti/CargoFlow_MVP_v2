"""Role-scoped identities and revocable sessions for the client and driver portals."""

import hashlib
import hmac
import re
import secrets
import time
from collections import OrderedDict

from registration import new_driver, text_field

SESSION_SECONDS = 7 * 86400
INVITE_SECONDS = 86400
ITERATIONS = 600_000
ROLES = ("client", "driver")


class AccessError(Exception):
    def __init__(self, message, status=401):
        super().__init__(message)
        self.status = status


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def password_hash(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, ITERATIONS)


class Accounts:
    def __init__(self, store):
        self.store = store
        self.attempts = OrderedDict()
        store.db.executescript("""
            CREATE TABLE IF NOT EXISTS accounts (
                subject TEXT PRIMARY KEY, role TEXT NOT NULL, email TEXT NOT NULL,
                name TEXT NOT NULL, salt BLOB NOT NULL, verifier BLOB NOT NULL, UNIQUE(role,email));
            CREATE TABLE IF NOT EXISTS account_sessions (
                token TEXT PRIMARY KEY, subject TEXT NOT NULL, expires REAL NOT NULL);
            CREATE INDEX IF NOT EXISTS sessions_by_expiry ON account_sessions(expires);
            CREATE TABLE IF NOT EXISTS driver_invites (
                driver TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, expires REAL NOT NULL);
        """)

    def issue_invite(self, driver):
        store = self.store
        with store.lock, store.db:
            if driver not in store.drivers():
                raise ValueError("Choose a driver")
            if store.db.execute("SELECT 1 FROM accounts WHERE subject=?", (driver,)).fetchone():
                raise ValueError("This driver already has an account")
            code = secrets.token_urlsafe(18)
            store.db.execute(
                "INSERT OR REPLACE INTO driver_invites VALUES (?,?,?)",
                (driver, digest(code), time.time() + INVITE_SECONDS),
            )
            return {"code": code}

    def limit(self, role, email, peer):
        now = time.monotonic()
        # Fixed ten-minute windows. Store a bounded number of keys on this single-process service.
        for key, maximum in (((role, "email", email), 12), ((role, "peer", peer), 100)):
            with self.store.lock:
                count, end = self.attempts.get(key, (0, 0))
                if end <= now:
                    count, end = 0, now + 600
                if count >= maximum:
                    raise AccessError("Too many attempts. Try again in ten minutes.", 429)
                self.attempts[key] = count + 1, end
                self.attempts.move_to_end(key)
                if len(self.attempts) > 8192:
                    self.attempts.popitem(last=False)

    def identify(self, role, token):
        if not token:
            return None
        with self.store.lock:
            row = self.store.db.execute(
                """
                SELECT a.subject, a.name, a.role FROM accounts a JOIN account_sessions s
                ON a.subject=s.subject WHERE a.role=? AND s.token=? AND s.expires>?""",
                (role, digest(token), time.time()),
            ).fetchone()
            return dict(row) if row else None

    def register_driver(self, name, code):
        """Called inside the same transaction that creates the login."""
        store = self.store
        if not code:
            subject, names = new_driver({"name": name})
            store.db.execute(
                "INSERT INTO registered_drivers VALUES (?,?,?)", (subject, names["uk"], names["en"])
            )
            return subject
        if not isinstance(code, str) or len(code) > 100:
            raise ValueError("Invalid or expired driver invitation")
        invite = store.db.execute(
            "SELECT driver FROM driver_invites WHERE token=? AND expires>?",
            (digest(code.strip()), time.time()),
        ).fetchone()
        if not invite:
            raise ValueError("Invalid or expired driver invitation")
        subject = invite[0]
        store.db.execute("DELETE FROM driver_invites WHERE driver=?", (subject,))
        for vehicle in store.vehicles():
            if vehicle["driver"] == subject:
                store._write_profile(vehicle["id"], {"automatic": False})
        return subject

    def authenticate(self, role, data, signup, peer, legacy=None):
        email = data.get("email")
        password = data.get("password")
        if role not in ROLES or not isinstance(email, str) or not isinstance(password, str):
            raise ValueError("Enter an email address and password")
        email = email.strip().casefold()
        if len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
            raise ValueError("Enter a valid email address")
        if len(password) > 256 or (signup and len(password) < 12):
            raise ValueError("Use a password of 12 to 256 characters")
        self.limit(role, email, peer)
        store = self.store
        with store.lock:
            row = store.db.execute(
                "SELECT * FROM accounts WHERE role=? AND email=?", (role, email)
            ).fetchone()
        salt = secrets.token_bytes(16) if signup or not row else row["salt"]
        verifier = password_hash(
            password, salt
        )  # Keep expensive hashing outside the simulation lock.
        with store.lock, store.db:
            if signup:
                if store.db.execute(
                    "SELECT 1 FROM accounts WHERE role=? AND email=?", (role, email)
                ).fetchone():
                    raise AccessError("Unable to create this account. Try signing in.", 409)
                name = text_field(data.get("name"), "account name")
                subject = (
                    self.register_driver(name, data.get("invite"))
                    if role == "driver"
                    else "C-" + secrets.token_hex(16)
                )
                store.db.execute(
                    "INSERT INTO accounts VALUES (?,?,?,?,?,?)",
                    (subject, role, email, name, salt, verifier),
                )
                if role == "driver":
                    store._notify(True)
            else:
                if not row or not hmac.compare_digest(row["verifier"], verifier):
                    raise AccessError("Incorrect email or password")
                subject, name = row["subject"], row["name"]
            if role == "client" and legacy and re.fullmatch(r"[A-Za-z0-9_-]{36}", legacy):
                # The old cookie proves possession of this browser's pre-account bookings.
                store.db.execute(
                    """UPDATE client_orders SET request_id='legacy-' || hex(randomblob(40))
                    WHERE owner=? AND request_id IN (SELECT request_id FROM client_orders WHERE owner=?)""",
                    (legacy, subject),
                )
                store.db.execute(
                    "UPDATE client_orders SET owner=? WHERE owner=?", (subject, legacy)
                )
            self.attempts.pop((role, "email", email), None)
            now = time.time()
            token = secrets.token_urlsafe(32)
            store.db.execute("DELETE FROM account_sessions WHERE expires<=?", (now,))
            store.db.execute(
                "INSERT INTO account_sessions VALUES (?,?,?)",
                (digest(token), subject, now + SESSION_SECONDS),
            )
            return {"subject": subject, "name": name, "role": role}, token

    def logout(self, role, token):
        with self.store.lock, self.store.db:
            self.store.db.execute(
                """DELETE FROM account_sessions WHERE token=? AND subject IN
                (SELECT subject FROM accounts WHERE role=?)""",
                (digest(token), role),
            )
