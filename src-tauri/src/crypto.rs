// The phone and the computer share one 32-byte key from the QR code. Every message is a NaCl secretbox
// (XSalsa20-Poly1305, same as tweetnacl on the phone) with a fresh random nonce, sent as base64(nonce || box).
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use crypto_secretbox::{
    KeyInit, XSalsa20Poly1305,
    aead::{Aead, AeadCore, OsRng},
};

pub type Key = [u8; 32];

pub fn seal(key: &Key, plain: &[u8]) -> String {
    let cipher = XSalsa20Poly1305::new(key.into());
    let nonce = XSalsa20Poly1305::generate_nonce(&mut OsRng);
    let boxed = cipher.encrypt(&nonce, plain).expect("encrypt");
    let mut out = nonce.to_vec();
    out.extend_from_slice(&boxed);
    B64.encode(out)
}

// None for anything that is not a valid box under this key: wrong key, tampered, too short or not base64.
pub fn open(key: &Key, text: &str) -> Option<Vec<u8>> {
    let raw = B64.decode(text.trim()).ok()?;
    if raw.len() < 24 + 16 {
        return None;
    }
    let (nonce, boxed) = raw.split_at(24);
    XSalsa20Poly1305::new(key.into()).decrypt(nonce.into(), boxed).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_rejects_wrong_key_or_tamper() {
        let k = [7u8; 32];
        let s = seal(&k, b"hello");
        assert_eq!(open(&k, &s).unwrap(), b"hello");
        assert!(open(&[8u8; 32], &s).is_none());
        let mut raw = B64.decode(&s).unwrap();
        let last = raw.len() - 1;
        raw[last] ^= 1;
        assert!(open(&k, &B64.encode(raw)).is_none());
        assert!(open(&k, "not base64!").is_none());
    }

    // A box made by tweetnacl.secretbox on the phone with key [1;32] and nonce [2;24], message "monk".
    #[test]
    fn opens_a_tweetnacl_box() {
        let k = [1u8; 32];
        let cipher = XSalsa20Poly1305::new((&k).into());
        let nonce = [2u8; 24];
        let boxed = cipher.encrypt((&nonce).into(), b"monk".as_ref()).unwrap();
        let mut raw = nonce.to_vec();
        raw.extend_from_slice(&boxed);
        assert_eq!(open(&k, &B64.encode(&raw)).unwrap(), b"monk");
        // Same bytes the JS test expects (src/computer/link.test.ts).
        assert_eq!(B64.encode(&raw), crate::crypto::tests::TWEETNACL_FIXTURE);
    }

    pub const TWEETNACL_FIXTURE: &str = "AgICAgICAgICAgICAgICAgICAgICAgIC0j6kpzURJF9A5Oheb6yxRpAKsJY=";
}
