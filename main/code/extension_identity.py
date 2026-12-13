"""Generate public keys used as stable Chrome identities for unpacked ZIPs."""
from base64 import b64encode
from ctypes import CDLL, POINTER, byref, c_char_p, c_int, c_size_t, c_ubyte, c_void_p, cast


def new_public_key():
    # The Alpine Python runtime already ships OpenSSL 3 for TLS.
    lib = CDLL("libcrypto.so.3")
    keygen = lib.EVP_PKEY_Q_keygen
    keygen.argtypes = [c_void_p, c_char_p, c_char_p]
    keygen.restype = c_void_p
    encode = lib.i2d_PUBKEY
    encode.argtypes = [c_void_p, POINTER(POINTER(c_ubyte))]
    encode.restype = c_int
    free = lib.EVP_PKEY_free
    free.argtypes = [c_void_p]
    free.restype = None
    key = keygen(None, None, b"RSA", c_size_t(2048))
    if not key:
        raise RuntimeError("Unable to generate extension identity")
    try:
        size = encode(key, None)
        if size <= 0:
            raise RuntimeError("Unable to serialize extension identity")
        buffer = (c_ubyte * size)()
        pointer = cast(buffer, POINTER(c_ubyte))
        if encode(key, byref(pointer)) != size:
            raise RuntimeError("Unable to serialize extension identity")
        return b64encode(bytes(buffer)).decode("ascii")
    finally:
        free(key)
