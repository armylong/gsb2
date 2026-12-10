// Public write path: idempotency, validation, durable append, apply.
#include "impl.h"

namespace calibdb {

ApplyOutcome Store::Impl::apply(const Batch& batch) {
  std::lock_guard<std::mutex> lk(mu);
  ensure_open();

  // Idempotency first: a resubmitted batch is a no-op even if later writes
  // would now make its records conflict.
  internal::BatchStamp stamp;
  if (batches.get(batch.id, stamp)) {
    if (stamp.fingerprint != fingerprint_of(batch)) {
      throw Error("batch id " + std::to_string(batch.id) +
                  " resubmitted with different content");
    }
    return ApplyOutcome{ApplyStatus::AlreadyApplied, stamp.seq};
  }

  validate(batch);  // throws on invalid input; nothing mutated

  u64 seq = head + 1;  // the first commit gets sequence 1
  u64 fp = fingerprint_of(batch);

  // Durability first: the WAL entry is fsynced before in-memory state moves.
  // Crash before the sync => nothing changed; crash after => reopen replays.
  append_wal_batch(seq, batch.id, fp, batch.records);
  apply_delta(seq, batch.id, fp, batch.records);

  ++batches_since_ckpt;
  if (opts.checkpoint_every_batches != 0 &&
      batches_since_ckpt >= opts.checkpoint_every_batches) {
    write_checkpoint_locked();
  }
  return ApplyOutcome{ApplyStatus::Applied, seq};
}

void Store::Impl::ensure_open() const {
  if (closed) throw Error("store is closed");
}

u64 Store::Impl::wal_bytes() const { return log ? log->size() : 0; }

}  // namespace calibdb
