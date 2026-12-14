(* A TAP 14 harness for the tests of test_stock.ml, a process per test (Unix.fork):

     test_stock.exe [--unit=FILE] [--test=NAME ...]

   runs the tests named (all by default) one after another, each in a child of its own, and prints
   a test point as each ends (duration_ms, location, error). With PROCTOR_COVERAGE_DIR set, a test's
   child writes its bisect_ppx counts to DIR/<n>/ (BISECT_FILE) beside test.json, the test it
   belongs to (src/coverage.ts, bisect). *)

let tests : (string * (unit -> unit)) list ref = ref []
let test name f = tests := !tests @ [ (name, f) ]

let arg prefix =
  Array.to_list Sys.argv
  |> List.filter_map (fun a ->
         let n = String.length prefix in
         if String.length a >= n && String.sub a 0 n = prefix then Some (String.sub a n (String.length a - n)) else None)

let rec mkdir_p d =
  if not (Sys.file_exists d) then (
    mkdir_p (Filename.dirname d);
    Unix.mkdir d 0o755)

let run () =
  let unit = match arg "--unit=" with u :: _ -> u | [] -> Sys.argv.(0) in
  let names = arg "--test=" in
  let chosen = List.filter (fun (n, _) -> names = [] || List.mem n names) !tests in
  let json s =
    let b = Buffer.create (String.length s + 2) in
    Buffer.add_char b '"';
    String.iter
      (function
        | '"' -> Buffer.add_string b "\\\""
        | '\\' -> Buffer.add_string b "\\\\"
        | '\n' -> Buffer.add_string b "\\n"
        | c when Char.code c < 32 -> Buffer.add_string b (Printf.sprintf "\\u%04x" (Char.code c))
        | c -> Buffer.add_char b c)
      s;
    Buffer.add_char b '"';
    Buffer.contents b
  in
  print_endline "TAP version 14";
  let failed = ref 0 in
  List.iteri
    (fun i (name, f) ->
      let n = i + 1 in
      let dir = Option.map (fun d -> Filename.concat d (Printf.sprintf "%04d" n)) (Sys.getenv_opt "PROCTOR_COVERAGE_DIR") in
      Option.iter
        (fun d ->
          mkdir_p d;
          let oc = open_out (Filename.concat d "test.json") in
          Printf.fprintf oc "{\"file\":%s,\"name\":[%s]}" (json unit) (json name);
          close_out oc)
        dir;
      flush stdout;
      match Unix.fork () with
      | 0 ->
          Option.iter (fun d -> Unix.putenv "BISECT_FILE" (Filename.concat d "bisect")) dir;
          let t0 = Unix.gettimeofday () in
          let error = match f () with () -> None | exception e -> Some (Printexc.to_string e) in
          let ms = (Unix.gettimeofday () -. t0) *. 1000. in
          Printf.printf "%s %d - %s\n  ---\n  duration_ms: %.3f\n  location: %s\n" (if error = None then "ok" else "not ok") n name ms (json (unit ^ ":1:1"));
          Option.iter (fun e -> Printf.printf "  error: %s\n" (json e)) error;
          print_endline "  ...";
          exit (if error = None then 0 else 1)
      | pid -> (
          match Unix.waitpid [] pid with
          | _, Unix.WEXITED 0 -> ()
          | _, Unix.WEXITED _ -> incr failed
          | _ ->
              incr failed;
              Printf.printf "not ok %d - %s\n  ---\n  error: \"the test's process was killed\"\n  ...\n" n name))
    chosen;
  Printf.printf "1..%d\n" (List.length chosen);
  exit (if !failed > 0 then 1 else 0)
