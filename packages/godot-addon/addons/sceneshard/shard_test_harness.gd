class_name ShardTestHarness
extends RefCounted
## Headless `.repro.jsonl` NDJSON fixture runner for `GdUnit4`, `GUT`, and CI verification (`addons/sceneshard/`).
## Replays frozen `EnvClosure`, keyframes (`iframe`), deltas (`pframe`), optional custom input handlers,
## read-only `ShardSignal` telemetry observations, and declarative `assert` checks.

var context: ShardContext = ShardContext.new()
var signal_observer: ShardSignal = ShardSignal.new()

var _state: Dictionary = {}


func run_ndjson(ndjson: String, action_handler: Callable = Callable()) -> Dictionary:
	var parsed: Dictionary = ShardProtocol.parse_replay_tape_ndjson(ndjson)
	var failures: PackedStringArray = PackedStringArray()
	if not bool(parsed.get("valid", false)):
		for err in parsed.get("errors", PackedStringArray()):
			failures.append(String(err))
		return {
			"passed": false,
			"replay_id": "",
			"assertions_run": 0,
			"failures": failures,
			"final_state": {},
		}

	var header: Dictionary = parsed.get("header", {})
	var replay_id: String = String(header.get("replayId", ""))
	var raw_closure: Variant = header.get("envClosure", {})
	if typeof(raw_closure) == TYPE_DICTIONARY:
		context = ShardContext.from_dict(raw_closure as Dictionary)

	signal_observer.clear()
	_state = {}

	var records: Array = parsed.get("records", [])
	var assertions_run: int = 0

	for entry in records:
		var rec: Dictionary = entry
		var rec_type: String = String(rec.get("recordType", ""))
		if rec_type == "header":
			continue

		var tick_val: int = ShardProtocol.to_non_negative_int(rec.get("tick"), 0)

		match rec_type:
			"iframe":
				if typeof(rec.get("replicatedWorld")) == TYPE_DICTIONARY:
					_state = (rec["replicatedWorld"] as Dictionary).duplicate(true)

			"pframe":
				if typeof(rec.get("delta")) == TYPE_DICTIONARY:
					ShardReplayPlayer._merge_delta_in_place(_state, rec["delta"] as Dictionary)
				if typeof(rec.get("events")) == TYPE_ARRAY:
					for ev_entry in rec["events"] as Array:
						if typeof(ev_entry) == TYPE_DICTIONARY:
							var ev_dict: Dictionary = ev_entry
							var ev_data: Dictionary = {}
							if typeof(ev_dict.get("data")) == TYPE_DICTIONARY:
								ev_data = ev_dict["data"] as Dictionary
							signal_observer.observe(String(ev_dict.get("event", "")), ev_data, tick_val)

			"env_patch":
				if typeof(rec.get("patch")) == TYPE_DICTIONARY:
					context.apply_env_patch(rec["patch"] as Dictionary)

			"input":
				if action_handler.is_valid():
					var seat_idx: int = ShardProtocol.to_non_negative_int(rec.get("seat"), 0)
					var action_name: String = String(rec.get("action", ""))
					var action_data: Dictionary = {}
					if typeof(rec.get("data")) == TYPE_DICTIONARY:
						action_data = (rec["data"] as Dictionary).duplicate(true)
					action_handler.call(_state, context, seat_idx, action_name, action_data, tick_val, self)

			"assert":
				assertions_run += 1
				var target: String = String(rec.get("target", ""))
				var path_expr: String = String(rec.get("path", ""))
				var expected: Variant = rec.get("equals")
				var actual: Variant = _resolve_assertion_target(target, path_expr)
				if not ShardProtocol.values_equal(actual, expected):
					failures.append(
						"Assertion failed at seq %d (tick %d, %s.%s): expected %s, got %s"
						% [
							ShardProtocol.to_non_negative_int(rec.get("seq"), 0),
							tick_val,
							target,
							path_expr,
							JSON.stringify(expected),
							JSON.stringify(actual),
						]
					)

	return {
		"passed": failures.is_empty(),
		"replay_id": replay_id,
		"assertions_run": assertions_run,
		"failures": failures,
		"final_state": _state.duplicate(true),
	}


func _resolve_assertion_target(target: String, path_expr: String) -> Variant:
	var root: Variant = null
	match target:
		"state":
			root = _state
		"telemetry":
			var obs: Array[Dictionary] = signal_observer.get_observations()
			root = {"count": obs.size(), "items": obs}
		_:
			return null
	return _resolve_dotted_path(root, path_expr)


static func _resolve_dotted_path(current: Variant, path_expr: String) -> Variant:
	if path_expr.is_empty():
		return current
	var segments: PackedStringArray = path_expr.split(".")
	var cursor: Variant = current
	for seg in segments:
		if typeof(cursor) == TYPE_DICTIONARY:
			var dict_val: Dictionary = cursor
			if not dict_val.has(seg):
				return null
			cursor = dict_val[seg]
		elif typeof(cursor) == TYPE_ARRAY:
			if not seg.is_valid_int():
				return null
			var idx: int = seg.to_int()
			var arr_val: Array = cursor
			if idx < 0 or idx >= arr_val.size():
				return null
			cursor = arr_val[idx]
		else:
			return null
	return cursor
