// An in-memory eCash node serving the parts of bcash's HTTP API used by the
// library. Broadcast transactions must be correctly signed and pay a fee.
const http = require('http');
const TX = require('bcash/lib/primitives/tx');
const MTX = require('bcash/lib/primitives/mtx');
const Coin = require('bcash/lib/primitives/coin');
const CoinView = require('bcash/lib/coins/coinview');
const Address = require('bcash/lib/primitives/address');

const TIP = 900000;

class FakeNode {
    constructor() {
        this.txs = new Map(); // txid => { tx, height, time }
        this.spent = new Map(); // 'txid/index' => txid of spender
        this.slp = new Map(); // 'txid/index' => slp record
        this.broadcasts = [];
        this.server = http.createServer((req, res) => this.handle(req, res));
    }

    async start() {
        await new Promise(resolve => this.server.listen(0, '127.0.0.1', resolve));
        this.url = 'http://127.0.0.1:' + this.server.address().port;
        return this;
    }

    stop() {
        this.server.closeAllConnections();
        return new Promise(resolve => this.server.close(resolve));
    }

    add(tx, height = -1, time = 0) {
        const txid = tx.txid();
        for (const { prevout } of tx.inputs)
            this.spent.set(prevout.txid() + '/' + prevout.index, txid);
        this.txs.set(txid, { tx, height, time });
        return txid;
    }

    // Load { txid: { hex, height, time } }
    load(fixture) {
        for (const { hex, height, time } of Object.values(fixture))
            this.add(TX.fromRaw(hex, 'hex'), height, time);
    }

    // Create a UTXO out of thin air
    fund(address, value, { height = TIP, slp } = {}) {
        const mtx = new MTX({ version: 2 });
        mtx.addOutpoint({ hash: Buffer.alloc(32, 1), index: this.txs.size });
        mtx.addOutput(Address.fromString(address, 'main'), value);
        const txid = this.add(mtx.toTX(), height, 1700000000);
        if (slp)
            this.slp.set(txid + '/0', slp);
        return { txid, vout: 0, satoshis: value };
    }

    view(tx) {
        const view = new CoinView();
        for (const { prevout } of tx.inputs) {
            const prev = this.txs.get(prevout.txid());
            if (prev)
                view.addCoin(Coin.fromTX(prev.tx, prevout.index, prev.height));
        }
        return view;
    }

    broadcast(hex) {
        const tx = TX.fromRaw(hex, 'hex');
        for (const { prevout } of tx.inputs) {
            if (this.spent.has(prevout.txid() + '/' + prevout.index))
                throw new Error('bad-txns-inputs-spent');
        }
        const view = this.view(tx);
        if (!tx.isSane() || !tx.verify(view))
            throw new Error('mandatory-script-verify-flag-failed');
        if (tx.getFee(view) < tx.getSize())
            throw new Error('insufficient priority');
        if (tx.outputs.some(output => output.value < 546 && output.script.raw[0] !== 0x6a))
            throw new Error('dust');
        this.broadcasts.push(this.add(tx));
    }

    txJSON(txid) {
        const { tx, height, time } = this.txs.get(txid);
        const json = { ...tx.getJSON('main', this.view(tx)), height, time };
        json.outputs.forEach((output, i) => {
            const spender = this.spent.get(txid + '/' + i);
            output.spentBy = spender ? { txid: spender } : null;
        });
        return json;
    }

    async handle(req, res) {
        const reply = (status, json) => {
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(json));
        };
        const url = new URL(req.url, this.url);
        const [type, id, addr = ''] = url.pathname.slice(1).split('/').map(decodeURIComponent);
        const address = addr.includes(':') ? addr : 'ecash:' + addr;

        if (type === 'broadcast') {
            let body = '';
            for await (const part of req)
                body += part;
            try {
                this.broadcast(JSON.parse(body).tx);
            } catch (e) {
                return reply(400, { error: { message: e.message } });
            }
            return reply(200, { success: true });
        }

        if (type === '')
            return reply(200, { network: 'main', chain: { height: TIP } });

        if (type === 'tx' && id !== 'address')
            return this.txs.has(id) ? reply(200, this.txJSON(id)) : reply(404, {});

        if (type === 'tx') {
            let txids = [...this.txs.keys()].filter(txid => {
                const { inputs, outputs } = this.txJSON(txid);
                return outputs.some(output => output.address === address)
                    || inputs.some(input => input.coin && input.coin.address === address);
            });
            if (url.searchParams.has('after'))
                txids = txids.slice(txids.indexOf(url.searchParams.get('after')) + 1);
            return reply(200, txids.slice(0, url.searchParams.get('limit') || 100).map(txid => this.txJSON(txid)));
        }

        if (type === 'token')
            return reply(200, { tokenId: id, ticker: 'TEST', name: 'Test', decimals: 2 });

        if (type === 'coin') {
            const coins = [];
            for (const [txid, { tx, height }] of this.txs) {
                tx.outputs.forEach((output, index) => {
                    const key = txid + '/' + index;
                    const owner = output.getAddress();
                    if (owner && owner.toString('main') === address && !this.spent.has(key))
                        coins.push({ ...output.getJSON('main'), hash: txid, index, height, slp: this.slp.get(key) });
                });
            }
            return reply(200, coins);
        }

        return reply(404, {});
    }
}

module.exports = FakeNode;
