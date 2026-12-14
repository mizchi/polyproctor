// The delivery service: GET /fee?postcode=150-0001 -> {"fee": 300}.
//
//	go run ./cmd/delivery -addr 127.0.0.1:0
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"time"

	"lunchbox/delivery/fee"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8081", "listen address")
	flag.Parse()
	http.HandleFunc("/fee", func(w http.ResponseWriter, r *http.Request) {
		f, err := fee.For(r.URL.Query().Get("postcode"), time.Now())
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("content-type", "application/json")
		json.NewEncoder(w).Encode(map[string]int{"fee": f})
	})
	l, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("delivery listening on http://%s\n", l.Addr())
	log.Fatal(http.Serve(l, nil))
}
