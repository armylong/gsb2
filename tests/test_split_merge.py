"""Split/merge invariance: how the input is cut must not change conclusions."""

import io
import json
import unittest

from inspection_review.engine import (
    ReviewBuilder,
    review_dataset,
    split_dataset,
)
from inspection_review.schema import decode_json_text, parse_dataset


def _payload():
    return {
        "report": {"reference": 0.0, "tolerance": 0.1, "unit": "V"},
        "records": [
            {"station": "A", "value": float(i % 17) / 100.0}
            for i in range(600)
        ]
        + [
            {"station": "B", "value": float(i % 23) / 200.0}
            for i in range(400)
        ]
        + [
            {"station": "C", "value": 0.02}
            for _ in range(50)
        ],
        "batches": [
            {"station": "A", "n": 5000, "mean": 0.001, "variance": 1e-4},
        ],
    }


def _verdicts(review):
    d = review.to_dict()
    return {s["group"]: s["verdict"] for s in d["stations"]} | {
        "global": d["global"]["verdict"]
    }


class TestSplitMergeInvariance(unittest.TestCase):
    def setUp(self):
        self.dataset = parse_dataset(_payload())
        self.whole = review_dataset(self.dataset)

    def test_any_shard_count_reproduces_whole(self):
        whole = self.whole.to_dict()
        for shards in (1, 2, 3, 5, 8, 13, 64):
            merged = ReviewBuilder()
            for part in split_dataset(self.dataset, shards):
                builder = ReviewBuilder()
                builder.load_dataset(part)
                merged.merge(builder)
            got = merged.finalize().to_dict()
            self.assertEqual(
                [s["verdict"] for s in got["stations"]],
                [s["verdict"] for s in whole["stations"]],
                msg=f"{shards} shards changed station verdicts",
            )
            self.assertEqual(got["global"]["verdict"],
                             whole["global"]["verdict"])
            self.assertEqual(got["global"]["n"], whole["global"]["n"])
            for a, b in zip(got["stations"], whole["stations"]):
                self.assertAlmostEqual(a["mean"], b["mean"], places=9)
                self.assertAlmostEqual(a["deviation"], b["deviation"], places=9)
                self.assertEqual(a["n"], b["n"])

    def test_merge_is_associative(self):
        """Merging in different tree shapes gives the same moments."""
        whole = self.whole.to_dict()["global"]

        def build(shards):
            merged = ReviewBuilder()
            for part in split_dataset(self.dataset, shards):
                b = ReviewBuilder()
                b.load_dataset(part)
                merged.merge(b)
            return merged.finalize().to_dict()["global"]

        flat = build(8)
        # merge pairwise in a different order
        from inspection_review.engine import split_dataset as carve

        builders = []
        for part in carve(self.dataset, 8):
            b = ReviewBuilder()
            b.load_dataset(part)
            builders.append(b)
        while len(builders) > 1:
            a = builders.pop(0)
            c = builders.pop(0)
            a.merge(c)
            builders.append(a)
        tree = builders[0].finalize().to_dict()["global"]
        for key in ("mean", "deviation", "pass_rate"):
            if flat[key] is None:
                self.assertIsNone(tree[key])
            else:
                self.assertAlmostEqual(flat[key], tree[key], places=9)
        self.assertEqual(flat["verdict"], tree["verdict"])

    def test_batch_import_matches_record_import(self):
        """The same readings as batch summaries must give the same verdict."""
        records = [
            {"station": "S", "unit": "V", "value": 5.0 + 0.01 * (i % 7 - 3)}
            for i in range(700)
        ]
        batches = [
            {
                "station": "S",
                "unit": "V",
                "n": 700,
                "mean": sum(r["value"] for r in records) / 700,
                "m2": sum(
                    (r["value"] - sum(x["value"] for x in records) / 700) ** 2
                    for r in records
                ),
            }
        ]
        meta = {"reference": 5.0, "tolerance": 0.05, "unit": "V"}
        a = review_dataset(parse_dataset({"report": meta, "records": records}))
        b = review_dataset(parse_dataset({"report": meta, "batches": batches}))
        da, db = a.to_dict(), b.to_dict()
        self.assertEqual(da["global"]["verdict"], db["global"]["verdict"])
        self.assertAlmostEqual(da["global"]["mean"], db["global"]["mean"], places=9)
        self.assertAlmostEqual(
            da["global"]["interval"]["low"],
            db["global"]["interval"]["low"],
            places=9,
        )

    def test_jsonl_and_json_agree(self):
        payload = _payload()
        text = "\n".join(json.dumps(row) for row in payload["records"])
        meta = dict(payload["report"])
        a = review_dataset(parse_dataset(payload))
        b = review_dataset(parse_dataset({"report": meta, "records": payload["records"]}))
        self.assertEqual(_verdicts(a), _verdicts(b))
        # JSON Lines without envelope: same records, tolerance given out of band
        builder = ReviewBuilder(tolerance=0.1, reference=0.0)
        builder.load_rows([json.loads(line) for line in text.splitlines()])
        c = builder.finalize()
        self.assertEqual(_verdicts(c), _verdicts(a))

    def test_record_order_does_not_change_conclusions(self):
        payload = _payload()
        rows = list(payload["records"]) + [
            dict(b, kind="batch") for b in payload["batches"]
        ]
        forward = review_dataset(
            parse_dataset({"report": payload["report"], "rows": rows})
        ).to_dict()
        backward = review_dataset(
            parse_dataset({"report": payload["report"], "rows": list(reversed(rows))})
        ).to_dict()
        self.assertEqual(
            [s["verdict"] for s in forward["stations"]],
            [s["verdict"] for s in backward["stations"]],
        )
        for a, b in zip(forward["stations"], backward["stations"]):
            self.assertAlmostEqual(a["mean"], b["mean"], places=9)
            self.assertAlmostEqual(a["interval"]["low"],
                                   b["interval"]["low"], places=9)


if __name__ == "__main__":
    unittest.main()
