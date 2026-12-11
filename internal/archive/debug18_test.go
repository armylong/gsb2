package archive

import (
	"fmt"
	"testing"
	"time"
)

func TestDebugPageErr(t *testing.T) {
	s, _ := openTest(t)
	for i := 0; i < 40; i++ {
		s.Publish(fmt.Sprintf("p%d", i), mkItems(int64(i*100+1), 100, "G"))
	}
	errs := map[string]int{}
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-stop:
				return
			default:
			}
			pg, err := s.Page(0, "", 50)
			if err != nil {
				errs[err.Error()]++
			}
			_ = pg
		}
	}()
	go func() {
		for i := 40; i < 140; i++ {
			s.Publish(fmt.Sprintf("q%d", i), mkItems(int64(i*100+1), 100, "G"))
			if i%3 == 0 {
				s.Retract(fmt.Sprintf("r%d", i), []int64{int64(i%7) + 10})
			}
			time.Sleep(time.Millisecond)
		}
	}()
	time.Sleep(1500 * time.Millisecond)
	close(stop)
	<-done
	fmt.Println(errs)
}
