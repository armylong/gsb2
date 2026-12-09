package docstore_test

import (
	"fmt"
	"os"

	"docstore"
)

// Example shows the core read/write API. It writes two documents with tags in
// a single atomic transaction, then reads them back through both the primary
// and secondary (tag) indexes under one consistent snapshot.
func Example_usage() {
	dir, err := os.MkdirTemp("", "docstore-example-*")
	if err != nil {
		panic(err)
	}
	defer os.RemoveAll(dir)

	db, err := docstore.Open(dir, &docstore.Options{
		AutoCompact:     true,
		MaxWALBytes:     8 << 20,
		CompactMinBytes: 1 << 20,
	})
	if err != nil {
		panic(err)
	}
	defer db.Close()

	// One atomic transaction: body and all tag changes become visible together.
	err = db.Update(func(tx *docstore.Tx) error {
		if err := tx.PutWithTags("doc-1", []byte(`{"title":"hello"}`),
			[]string{"red", "urgent"}); err != nil {
			return err
		}
		if err := tx.PutWithTags("doc-2", []byte(`{"title":"world"}`),
			[]string{"red"}); err != nil {
			return err
		}
		return tx.TagAdd("doc-2", "draft")
	})
	if err != nil {
		panic(err)
	}

	// Snapshot read: primary and secondary indexes are always consistent.
	err = db.View(func(tx *docstore.Tx) error {
		body, ok, _ := tx.Get("doc-1")
		fmt.Println("doc-1:", string(body), ok)

		tags, _, _ := tx.TagsOf("doc-1")
		fmt.Println("doc-1 tags:", tags)

		var keys []string
		for key := range tx.TagDocs("red") {
			keys = append(keys, key)
		}
		fmt.Println("red docs:", keys)
		return nil
	})
	if err != nil {
		panic(err)
	}

	fmt.Println("documents:", db.Stats().Docs)
	// Output:
	// doc-1: {"title":"hello"} true
	// doc-1 tags: [red urgent]
	// red docs: [doc-1 doc-2]
	// documents: 2
}
