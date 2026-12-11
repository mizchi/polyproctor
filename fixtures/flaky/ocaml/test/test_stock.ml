(* The stock's tests, on the harness of tap.ml (a process per test). *)
open Stock

let () = Tap.test "restock adds" (fun () -> assert (restock 5 = 15))
let () = Tap.test "survives concurrent updates" (fun () -> assert (concurrent_take 10 2 3 = 5))
let () = Tap.test "takes nothing" (fun () -> assert (concurrent_take 4 0 0 = 4))
let () = Tap.run ()
