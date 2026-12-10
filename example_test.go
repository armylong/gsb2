package streamyaml_test

import (
	"fmt"

	"streamyaml"
)

// ExampleParser_stream shows feeding network-sized fragments and receiving
// full-path key/value updates as soon as each value completes.
func ExampleParser_stream() {
	var out []string
	p := streamyaml.NewParser(
		streamyaml.HandlerFunc(func(e streamyaml.Event) {
			if e.Kind == streamyaml.Value {
				out = append(out, e.Path.String()+"="+e.Value)
			}
		}),
		streamyaml.WithSkipErrors(),
	)

	fragments := []string{
		"ser",
		"vices:\n  api:\n    image: nginx",
		":1.25\n    ports:\n      - 8080\n",
	}
	for _, frag := range fragments {
		if _, err := p.Write([]byte(frag)); err != nil {
			panic(err)
		}
	}
	if err := p.Close(); err != nil {
		panic(err)
	}

	for _, line := range out {
		fmt.Println(line)
	}
	// Output:
	// services.api.image=nginx:1.25
	// services.api.ports[0]=8080
}

// ExampleKVStore shows the convenience extraction layer.
func ExampleKVStore() {
	store := streamyaml.NewKVStore(nil)
	input := "db:\n  host: localhost\n  port: 5432\n"
	if err := streamyaml.ParseBytes([]byte(input), store); err != nil {
		panic(err)
	}
	host, _ := store.Get("db", "host")
	port, _ := store.Get("db", "port")
	fmt.Println(host, port)
	// Output: localhost 5432
}
