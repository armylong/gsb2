package main

import "os"

func dirSize(dir string) int64 {
	var total int64
	ents, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	for _, e := range ents {
		info, err := e.Info()
		if err != nil {
			continue
		}
		if e.IsDir() {
			total += dirSize(dir + "/" + e.Name())
		} else {
			total += info.Size()
		}
	}
	return total
}
