class_name ShardReplayPlayer
extends Node
## Keyframe (`iframe`) + delta (`pframe`) replay scrubber and seeker (`addons/sceneshard/`).
## Seeks to the nearest preceding keyframe (`<= target_tick`) and folds P-frame deltas forward in memory.

signal replay_loaded(replay_id: String)
signal tick_projected(tick: int, world_state: Dictionary)

var replay_id: String = ""
var current_tick: int = 0
var context: ShardContext = ShardContext.new()
var synchronizer: ShardSynchronizer = null

var _header: Dictionary = {}
var _records: Array[Dictionary] = []


func load_ndjson(ndjson: String) -> bool:
	var parsed: Dictionary = ShardProtocol.parse_replay_tape_ndjson(ndjson)
	if not bool(parsed.get("valid", false)):
		return false

	_header = parsed.get("header", {})
	_records = parsed.get("records", [])
	replay_id = String(_header.get("replayId", ""))
	var raw_closure: Variant = _header.get("envClosure", {})
	if typeof(raw_closure) == TYPE_DICTIONARY:
		context = ShardContext.from_dict(raw_closure as Dictionary)
	current_tick = 0
	replay_loaded.emit(replay_id)
	return true


func find_nearest_iframe(target_tick: int) -> Dictionary:
	if target_tick < 0:
		return {}
	var best: Dictionary = {}
	var best_tick: int = -1
	for rec in _records:
		if String(rec.get("recordType", "")) != "iframe":
			continue
		var tick_val: int = ShardProtocol.to_non_negative_int(rec.get("tick"))
		if tick_val >= 0 and tick_val <= target_tick and tick_val >= best_tick:
			best = rec
			best_tick = tick_val
	return best.duplicate(true)


func seek_to_tick(target_tick: int) -> Dictionary:
	if _header.is_empty() or target_tick < 0:
		return {}

	var raw_closure: Variant = _header.get("envClosure", {})
	if typeof(raw_closure) == TYPE_DICTIONARY:
		context = ShardContext.from_dict(raw_closure as Dictionary)

	var anchor_iframe: Dictionary = find_nearest_iframe(target_tick)
	if anchor_iframe.is_empty():
		return {}

	var anchor_seq: int = ShardProtocol.to_non_negative_int(anchor_iframe.get("seq"), 0)
	var anchor_tick: int = ShardProtocol.to_non_negative_int(anchor_iframe.get("tick"), 0)
	var world: Dictionary = {}
	if typeof(anchor_iframe.get("replicatedWorld")) == TYPE_DICTIONARY:
		world = (anchor_iframe["replicatedWorld"] as Dictionary).duplicate(true)

	for rec in _records:
		var rec_type: String = String(rec.get("recordType", ""))
		if rec_type == "header":
			continue
		var rec_tick: int = ShardProtocol.to_non_negative_int(rec.get("tick"), 0)
		var rec_seq: int = ShardProtocol.to_non_negative_int(rec.get("seq"), 0)
		if rec_tick > target_tick:
			continue

		if rec_type == "env_patch":
			if typeof(rec.get("patch")) == TYPE_DICTIONARY:
				context.apply_env_patch(rec["patch"] as Dictionary)
		elif rec_type == "pframe" and rec_seq > anchor_seq and rec_tick >= anchor_tick:
			if typeof(rec.get("delta")) == TYPE_DICTIONARY:
				_merge_delta_in_place(world, rec["delta"] as Dictionary)

	current_tick = target_tick
	if synchronizer != null:
		synchronizer.apply_replicated_world(world)
	tick_projected.emit(current_tick, world.duplicate(true))
	return world


static func _merge_delta_in_place(world: Dictionary, delta: Dictionary) -> void:
	for key in delta.keys():
		var incoming: Variant = delta[key]
		if typeof(incoming) == TYPE_DICTIONARY and world.has(key) and typeof(world[key]) == TYPE_DICTIONARY:
			var sub: Dictionary = (world[key] as Dictionary).duplicate(true)
			var inc_dict: Dictionary = incoming
			for sub_key in inc_dict.keys():
				sub[sub_key] = inc_dict[sub_key]
			world[key] = sub
		elif typeof(incoming) == TYPE_DICTIONARY:
			world[key] = (incoming as Dictionary).duplicate(true)
		elif typeof(incoming) == TYPE_ARRAY:
			world[key] = (incoming as Array).duplicate(true)
		else:
			world[key] = incoming
