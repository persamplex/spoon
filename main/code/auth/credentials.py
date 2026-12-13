import secrets


class Credentials:
    def __init__(self, password):
        self.password = password.encode()

    def verify(self, password):
        return isinstance(password, str) and secrets.compare_digest(password.encode(), self.password)
