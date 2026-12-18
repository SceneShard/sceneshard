class_name ShardContext
extends RefCounted
## Frozen session environment reader (`EnvClosure`) and deterministic virtual session clock.
## Exposes session-start feature flags, durable non-PII claims, participant metadata,
## and `now()` timestamps without ambient system clock drift.

var _build_sha: String = ""
var _rules_version: String = ""
var _seed: String = ""
var _epoch_ms: int = 0
var _elapsed_ms: int = 0
var _flags: Dictionary = {}
var _claims: Dictionary = {}
var _match_config: Dictionary = {}
var _participants_by_seat: Dictionary = {}


static func from_dict(closure: Dictionary) -> ShardContext:
	var ctx: ShardContext = ShardContext.new()
	ctx._hydrate(closure)
	return ctx


func _hydrate(closure: Dictionary) -> void:
	_build_sha = String(closure.get("buildSha", ""))
	_rules_version = String(closure.get("rulesVersion", ""))
	_seed = String(closure.get("seed", ""))
	var parsed_epoch: int = ShardProtocol.to_non_negative_int(closure.get("epochMs"), 0)
	_epoch_ms = parsed_epoch
	_elapsed_ms = 0

	_flags = {}
	var raw_flags: Variant = closure.get("flags", {})
	if typeof(raw_flags) == TYPE_DICTIONARY:
		var flags_dict: Dictionary = raw_flags
		_flags = flags_dict.duplicate(true)

	_claims = {}
	var raw_claims: Variant = closure.get("claims", [])
	if typeof(raw_claims) == TYPE_ARRAY:
		var claims_arr: Array = raw_claims
		for item in claims_arr:
			_claims[String(item)] = true

	_match_config = {}
	var raw_config: Variant = closure.get("matchConfig", {})
	if typeof(raw_config) == TYPE_DICTIONARY:
		var cfg_dict: Dictionary = raw_config
		_match_config = cfg_dict.duplicate(true)

	_participants_by_seat = {}
	var raw_participants: Variant = closure.get("participants", [])
	if typeof(raw_participants) == TYPE_ARRAY:
		var part_arr: Array = raw_participants
		for entry in part_arr:
			if typeof(entry) == TYPE_DICTIONARY:
				var part_dict: Dictionary = entry
				var seat_idx: int = ShardProtocol.to_non_negative_int(part_dict.get("seat"))
				if seat_idx >= 0:
					_participants_by_seat[seat_idx] = part_dict.duplicate(true)


func get_build_sha() -> String:
	return _build_sha


func get_rules_version() -> String:
	return _rules_version


func get_seed() -> String:
	return _seed


func get_epoch_ms() -> int:
	return _epoch_ms


## Deterministic virtual session clock (`epochMs + elapsed_ms`) for live sessions and local replay tests.
func now() -> int:
	return _epoch_ms + _elapsed_ms


func set_elapsed_ms(elapsed_ms: int) -> void:
	_elapsed_ms = maxi(0, elapsed_ms)


func advance_clock_ms(delta_ms: int) -> int:
	if delta_ms > 0:
		_elapsed_ms += delta_ms
	return now()


func get_flag(flag_key: String, default_value: Variant = null) -> Variant:
	if not _flags.has(flag_key):
		return default_value
	var entry: Variant = _flags.get(flag_key)
	if typeof(entry) == TYPE_DICTIONARY:
		var entry_dict: Dictionary = entry
		if entry_dict.has("value"):
			return entry_dict["value"]
	return entry


func get_flag_variant(flag_key: String) -> String:
	if not _flags.has(flag_key):
		return ""
	var entry: Variant = _flags.get(flag_key)
	if typeof(entry) == TYPE_DICTIONARY:
		var entry_dict: Dictionary = entry
		return String(entry_dict.get("variant", ""))
	return ""


## Checks whether a durable non-PII entitlement claim (e.g. `"founder_pack"`) is present.
## When `seat >= 0`, checks the specific seat's claims first, falling back to session claims.
func has_claim(claim: String, seat: int = -1) -> bool:
	if seat >= 0 and _participants_by_seat.has(seat):
		var part: Dictionary = _participants_by_seat[seat]
		var seat_claims: Variant = part.get("claims", [])
		if typeof(seat_claims) == TYPE_ARRAY:
			var arr: Array = seat_claims
			for item in arr:
				if String(item) == claim:
					return true
	return _claims.has(claim)


func get_match_config() -> Dictionary:
	return _match_config.duplicate(true)


func get_participant(seat: int) -> Dictionary:
	if not _participants_by_seat.has(seat):
		return {}
	var part: Dictionary = _participants_by_seat[seat]
	return part.duplicate(true)


## Applies a recorded `env_patch` update to the session flags.
func apply_env_patch(patch: Dictionary) -> void:
	for key in patch.keys():
		var key_str: String = String(key)
		var new_val: Variant = patch[key]
		if typeof(new_val) == TYPE_DICTIONARY and (new_val as Dictionary).has("value"):
			_flags[key_str] = (new_val as Dictionary).duplicate(true)
		elif _flags.has(key_str) and typeof(_flags[key_str]) == TYPE_DICTIONARY:
			var updated: Dictionary = (_flags[key_str] as Dictionary).duplicate(true)
			updated["value"] = new_val
			_flags[key_str] = updated
		else:
			_flags[key_str] = {"value": new_val}
