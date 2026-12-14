// ECIES, compatible with eccrypto, eccrypto-js and bitcore-ecies (Jeton fork)
const secp256k1 = require('bcrypto/lib/secp256k1');
const SHA256 = require('bcrypto/lib/sha256');
const SHA512 = require('bcrypto/lib/sha512');
const aes = require('bcrypto/lib/aes');
const random = require('bcrypto/lib/random');
const safe = require('bcrypto/lib/safe');

function deriveKeys(privateKey, publicKey) {
    // Hash of the x coordinate of the shared point
    const shared = secp256k1.derive(publicKey, privateKey, true).slice(1);
    const hash = SHA512.digest(shared);
    return { encryptionKey: hash.slice(0, 32), macKey: hash.slice(32) };
}

const computeMac = (macKey, { iv, ephemPublicKey, ciphertext }) =>
    SHA256.mac(Buffer.concat([iv, ephemPublicKey, ciphertext]), macKey);

module.exports = {

    // Returns { iv, ephemPublicKey, ciphertext, mac }
    async encrypt(publicKey, data) {
        const ephemPrivateKey = secp256k1.privateKeyGenerate();
        const ephemPublicKey = secp256k1.publicKeyCreate(ephemPrivateKey, false);
        const { encryptionKey, macKey } = deriveKeys(ephemPrivateKey, publicKey);
        const iv = random.randomBytes(16);
        const ciphertext = aes.encipher(data, encryptionKey, iv);
        const mac = computeMac(macKey, { iv, ephemPublicKey, ciphertext });
        return { iv, ephemPublicKey, ciphertext, mac };
    },

    async decrypt(privateKey, struct) {
        const { encryptionKey, macKey } = deriveKeys(privateKey, struct.ephemPublicKey);
        if (!safe.safeEqual(computeMac(macKey, struct), struct.mac))
            throw new Error('Bad MAC');
        return aes.decipher(struct.ciphertext, encryptionKey, struct.iv);
    }
};
