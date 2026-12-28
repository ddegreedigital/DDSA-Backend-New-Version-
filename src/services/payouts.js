// Payout & remittance execution. Accrued earnings (and the WHT ledger) are
// swept into a batch, which a SEPARATE role must approve before any money moves
// (segregation of duties). Funds sweep accrued -> reserved on draft, and
// reserved -> available on execute (in real mode this is where the bank/FCMB
// disbursement call goes). Reject returns reserved -> accrued.
const { ApiError } = require('../middleware/error');
const events = require('./events');
const providers = require('./providers');
const config = require('../config');

const round2 = (n) => Math.round(Number(n) * 100) / 100;

// Draft a batch of the given kind, sweeping the eligible balances into it.
async function createBatch(client, kind, createdBy, provider) {
  const prov = provider || config.paymentProvider;
  if (!providers.names.includes(prov)) throw new ApiError(400, `Unknown provider: ${prov}`);
  const batch = (await client.query(
    `INSERT INTO payout_batches (kind, created_by, provider) VALUES ($1,$2,$3) RETURNING *`,
    [kind, createdBy, prov]
  )).rows[0];
  let total = 0;

  if (kind === 'agent_payout' || kind === 'gam_pool') {
    // Sweep every wallet that has an accrued balance into reserved.
    const wallets = (await client.query(
      `SELECT user_id, balance_accrued FROM wallets WHERE balance_accrued > 0 FOR UPDATE`
    )).rows;
    for (const w of wallets) {
      const amt = round2(w.balance_accrued);
      await client.query(
        `INSERT INTO payout_items (batch_id, user_id, amount) VALUES ($1,$2,$3)`,
        [batch.id, w.user_id, amt]
      );
      await client.query(
        `UPDATE wallets SET balance_accrued = 0, balance_reserved = balance_reserved + $1, updated_at=now()
         WHERE user_id = $2`,
        [amt, w.user_id]
      );
      total = round2(total + amt);
    }
  } else if (kind === 'wht_remittance') {
    // Aggregate the unremitted withholding ledger into a single FIRS line.
    const r = (await client.query(
      `SELECT COALESCE(SUM(wht_amount),0) AS wht FROM tax_withholdings WHERE remitted_batch_id IS NULL`
    )).rows[0];
    total = round2(r.wht);
    if (total > 0) {
      await client.query(
        `INSERT INTO payout_items (batch_id, user_id, payee, amount) VALUES ($1,NULL,'FIRS',$2)`,
        [batch.id, total]
      );
      await client.query(
        `UPDATE tax_withholdings SET remitted_batch_id = $1 WHERE remitted_batch_id IS NULL`,
        [batch.id]
      );
    }
  }

  await client.query(`UPDATE payout_batches SET total_amount = $1 WHERE id = $2`, [total, batch.id]);
  return getBatch(client, batch.id);
}

async function getBatch(client, id) {
  const batch = (await client.query(`SELECT * FROM payout_batches WHERE id=$1`, [id])).rows[0];
  if (!batch) throw new ApiError(404, 'Batch not found');
  batch.items = (await client.query(
    `SELECT id, user_id, payee, amount, status, provider_ref, failure_reason
     FROM payout_items WHERE batch_id=$1 ORDER BY created_at`, [id]
  )).rows;
  return batch;
}

async function approve(client, id, approverId) {
  const b = (await client.query(`SELECT * FROM payout_batches WHERE id=$1 FOR UPDATE`, [id])).rows[0];
  if (!b) throw new ApiError(404, 'Batch not found');
  if (b.status !== 'DRAFT') throw new ApiError(409, `Cannot approve a ${b.status} batch`, 'BAD_STATE');
  if (b.created_by && approverId && b.created_by === approverId)
    throw new ApiError(403, 'The batch creator cannot approve it', 'SEGREGATION');
  await client.query(
    `UPDATE payout_batches SET status='APPROVED', approved_by=$1 WHERE id=$2`, [approverId, id]
  );
  if (b.created_by) await events.emit(client, {
    userId: b.created_by, type: 'payout.approved',
    title: 'Payout batch approved',
    body: `Your ${b.kind} batch of ${b.total_amount} was approved and is ready to execute`,
    data: { batch_id: id, kind: b.kind, total: Number(b.total_amount) },
  });
  return getBatch(client, id);
}

async function reject(client, id) {
  const b = (await client.query(`SELECT * FROM payout_batches WHERE id=$1 FOR UPDATE`, [id])).rows[0];
  if (!b) throw new ApiError(404, 'Batch not found');
  if (b.status !== 'DRAFT') throw new ApiError(409, `Cannot reject a ${b.status} batch`, 'BAD_STATE');
  // Return swept funds to accrued; release the remittance ledger.
  const items = (await client.query(`SELECT user_id, amount FROM payout_items WHERE batch_id=$1`, [id])).rows;
  for (const it of items) {
    if (it.user_id) {
      await client.query(
        `UPDATE wallets SET balance_reserved = balance_reserved - $1, balance_accrued = balance_accrued + $1, updated_at=now()
         WHERE user_id=$2`, [it.amount, it.user_id]
      );
    }
  }
  await client.query(`UPDATE tax_withholdings SET remitted_batch_id=NULL WHERE remitted_batch_id=$1`, [id]);
  await client.query(`UPDATE payout_batches SET status='REJECTED' WHERE id=$1`, [id]);
  return getBatch(client, id);
}

// Execute (or retry) a batch: each disbursement goes through the chosen
// provider. A successful item moves reserved -> available and is marked PAID
// with the provider reference; a failed one stays reserved and is marked FAILED
// with a reason. The batch is EXECUTED only when every item is PAID, otherwise
// PARTIAL — so a failed transfer can be fixed (e.g. add the payee's account)
// and the batch re-executed, which skips the items already PAID. Idempotent.
async function execute(client, id) {
  const b = (await client.query(`SELECT * FROM payout_batches WHERE id=$1 FOR UPDATE`, [id])).rows[0];
  if (!b) throw new ApiError(404, 'Batch not found');
  if (b.status !== 'APPROVED' && b.status !== 'PARTIAL')
    throw new ApiError(409, 'Batch must be APPROVED before execution', 'NOT_APPROVED');
  const provider = providers.get(b.provider);
  // Only items not already settled are (re)attempted.
  const items = (await client.query(
    `SELECT id, user_id, payee, amount FROM payout_items WHERE batch_id=$1 AND status <> 'PAID'`, [id]
  )).rows;

  for (const it of items) {
    let account = null;
    if (it.user_id) {
      account = (await client.query(
        `SELECT bank_code, nuban, full_name AS name FROM users WHERE id=$1`, [it.user_id]
      )).rows[0];
    } else {
      account = config.firsAccount; // external remittance (e.g. FIRS)
    }
    const res = await provider.disburse({ amount: Number(it.amount), account, payee: it.payee || (account && account.name) });

    if (res.ok) {
      if (it.user_id) {
        await client.query(
          `UPDATE wallets SET balance_reserved = balance_reserved - $1, balance_available = balance_available + $1, updated_at=now()
           WHERE user_id=$2`, [it.amount, it.user_id]
        );
        await events.emit(client, {
          userId: it.user_id, type: 'payout.paid',
          title: 'Payout disbursed',
          body: `${it.amount} disbursed via ${provider.name} (ref ${res.ref})`,
          data: { batch_id: id, amount: Number(it.amount), ref: res.ref },
        });
      }
      await client.query(
        `UPDATE payout_items SET status='PAID', provider_ref=$1, failure_reason=NULL WHERE id=$2`,
        [res.ref, it.id]
      );
    } else {
      await client.query(
        `UPDATE payout_items SET status='FAILED', failure_reason=$1 WHERE id=$2`,
        [res.reason || 'DISBURSEMENT_FAILED', it.id]
      );
    }
  }

  const left = (await client.query(
    `SELECT COUNT(*) AS n FROM payout_items WHERE batch_id=$1 AND status <> 'PAID'`, [id]
  )).rows[0];
  const done = Number(left.n) === 0;
  await client.query(
    `UPDATE payout_batches SET status=$1, executed_at=CASE WHEN $2 THEN now() ELSE executed_at END WHERE id=$3`,
    [done ? 'EXECUTED' : 'PARTIAL', done, id]
  );
  return getBatch(client, id);
}

// Ops set/correct a payee's disbursement account (needed to clear a failed item).
async function setPayeeAccount(client, userId, bankCode, nuban) {
  const r = await client.query(
    `UPDATE users SET bank_code=$1, nuban=$2 WHERE id=$3 RETURNING id, login, bank_code, nuban`,
    [bankCode, nuban, userId]
  );
  if (!r.rowCount) throw new ApiError(404, 'User not found');
  return r.rows[0];
}

module.exports = { createBatch, getBatch, approve, reject, execute, setPayeeAccount };
