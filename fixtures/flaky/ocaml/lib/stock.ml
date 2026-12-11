(* Stock keeping. probes/flaky-sim.ts breaks restock_by for a few runs (a real failure, not a flake). *)

(* How many items a restock adds. *)
let restock_by = 10

let restock stock = stock + restock_by

(* A number in 0..9 that differs from run to run: stands in for the scheduling of two threads. *)
let race () =
  Random.self_init ();
  Random.int 10

(* Two updates at once lose one 20% of the time. *)
let concurrent_take stock a b = if race () < 2 then stock - a else stock - a - b
