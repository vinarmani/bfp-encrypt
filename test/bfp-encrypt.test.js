const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { bfp: Bfp } = require('bitcoinfiles-node');
const { BfpEncrypt } = require('..');
const FakeNode = require('./fake-node');
// A message from 2020, encrypted with eccrypto-js
const chain = require('./fixtures/chain.json');

// Keys of the examples in the README
const SENDER_WIF = 'L2UzaFZxz6ATgo4zTiNXmR9ioHbtdcyhG89cLdSZGFwdMamDV14u';
const SENDER = 'ecash:qpjvzz50gscheeh0fk6mnpr70zrf8lzccunyg4yehk';
const RECIPIENT_WIF = 'KwR6LVssEsTNV238wDCqhAbtvRquNWg8425AkujYDe5pRrMg1LjE';
const RECIPIENT_KEY = '02551b0063575007fe4e757f37cda5f03144d207bc19404ea1a37c1f1cceb12a3b';
const RECIPIENT = 'ecash:qqcrlpjfkjwaep56c42fnlhj3uancz8wsg6uwkf6v4';

const data = Buffer.from('Some data to encrypt');
let node, bfpEnc;

before(async () => {
    mock.method(console, 'log', () => {});
    mock.method(console, 'error', () => {});
    node = await new FakeNode().start();
    node.load(chain);
    bfpEnc = new BfpEncrypt(new Bfp('mainnet', node.url));
});

after(() => node.stop());

test('uses eCash mainnet by default', () => {
    const { bfp, network } = new BfpEncrypt();
    assert.equal(network, bfp.network);
    assert.equal(network.networkstring, 'mainnet');
});

test('decrypts a message sent with an earlier version', async () => {
    const message = await bfpEnc.fetchEncryptedData('bitcoinfile:' + Object.keys(chain)[0], RECIPIENT_WIF);
    assert.equal(message.toString(), 'You can put whatever kind of data or message you want right here as a buffer');
});

test('sends encrypted data to the address of the recipient', async () => {
    // The public key can be a Buffer or a hex string
    for (const key of [Buffer.from(RECIPIENT_KEY, 'hex'), RECIPIENT_KEY]) {
        node.fund(SENDER, 100000, { height: -1 });
        const uri = await bfpEnc.sendData(data, SENDER_WIF, key, 'name', '.txt');
        const txid = uri.replace('bitcoinfile:', '');
        assert.equal(node.txJSON(txid).outputs[1].address, RECIPIENT);

        const { filename, fileext } = await bfpEnc.bfp.bitdb.getFileMetadata(uri);
        assert.deepEqual([filename, fileext], ['name', '.txt.enc']);
        const { fileBuf } = await bfpEnc.bfp.downloadFile(uri);
        assert.ok(!fileBuf.includes(data));

        assert.deepEqual(await bfpEnc.fetchEncryptedData(uri, RECIPIENT_WIF), data);
        await assert.rejects(bfpEnc.fetchEncryptedData(uri, SENDER_WIF), /Error trying to decrypt/);
    }
});

test('needs a UTXO which pays for the upload', async () => {
    const poor = new FakeNode();
    await poor.start();
    try {
        const enc = new BfpEncrypt(new Bfp('mainnet', poor.url));
        const send = () => enc.sendData(data, SENDER_WIF, RECIPIENT_KEY, 'name', '.txt');
        await assert.rejects(send(), /There are no UTXOs/);
        poor.fund(SENDER, 600);
        await assert.rejects(send(), /inadequate funds/);
        assert.equal(poor.broadcasts.length, 0);
    } finally {
        await poor.stop();
    }
});
