import hashlib
import secrets
import time
from http.cookies import SimpleCookie, CookieError


class Sessions:
    name = "spoon_session"
    lifetime = 604800

    def __init__(self, database, password):
        self.database = database
        self.key = hashlib.sha256(password.encode()).digest()

    def digest(self, token):
        return hashlib.sha256(self.key + token.encode()).hexdigest()

    def token(self, header):
        try:
            cookie = SimpleCookie(header or "")
            return cookie[self.name].value if self.name in cookie else ""
        except CookieError:
            return ""

    def valid(self, header):
        token = self.token(header)
        return bool(token and self.database.session_valid(self.digest(token), int(time.time())))

    def create(self):
        token = secrets.token_urlsafe(32)
        self.database.create_session(self.digest(token), int(time.time()) + self.lifetime)
        return self.cookie(token, self.lifetime)

    def revoke(self, header):
        token = self.token(header)
        if token:
            self.database.delete_session(self.digest(token))
        return self.cookie("", 0)

    def cookie(self, token, age):
        return f"{self.name}={token}; Path=/; Max-Age={age}; HttpOnly; Secure; SameSite=Strict"
