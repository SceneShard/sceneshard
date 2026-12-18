class_name ShardProtocol
extends RefCounted
## Coupled `Pre-1.0` SceneShard client wire framing and `.repro.jsonl` NDJSON codec (`addons/sceneshard/`).
## Version-coupled with `@sceneshard/protocol`.

const PACKAGE_VERSION: String = "0.0.1"
const WIRE_VERSION: String = "0.1.0-pre.1"

const ROLE_DEVELOPER: String = "developer"
const ROLE_QA: String = "qa"
const ROLE_PLAYTESTER: String = "playtester"
const ROLE_PLAYER: String = "player"


static func is_compatible_wire_version(version: String) -> bool:
	return version == WIRE_VERSION


static func role_rank(role: String) -> int:
	match role:
		ROLE_DEVELOPER:
			return 3
		ROLE_QA:
			return 2
		ROLE_PLAYTESTER:
			return 1
		ROLE_PLAYER:
			return 0
		_:
			return -1


static func has_minimum_role(actual_role: String, required_role: String) -> bool:
	var actual_rank: int = role_rank(actual_role)
	var required_rank: int = role_rank(required_role)
	return actual_rank >= 0 and required_rank >= 0 and actual_rank >= required_rank


## Safely extracts a non-negative integer even after `JSON.parse_string()` coerces JSON numbers to `float`.
static func to_non_negative_int(value: Variant, fallback: int = -1) -> int:
	if typeof(value) == TYPE_INT:
		return value if value >= 0 else fallback
	if typeof(value) == TYPE_FLOAT:
		var float_val: float = value
		if not is_nan(float_val) and not is_inf(float_val) and floor(float_val) == float_val and float_val >= 0.0:
			return int(float_val)
	return fallback


static func values_equal(lhs: Variant, rhs: Variant) -> bool:
	var lhs_type: int = typeof(lhs)
	var rhs_type: int = typeof(rhs)
	if (lhs_type == TYPE_INT or lhs_type == TYPE_FLOAT) and (rhs_type == TYPE_INT or rhs_type == TYPE_FLOAT):
		return is_equal_approx(float(lhs), float(rhs))
	if lhs_type == TYPE_ARRAY and rhs_type == TYPE_ARRAY:
		var lhs_arr: Array = lhs
		var rhs_arr: Array = rhs
		if lhs_arr.size() != rhs_arr.size():
			return false
		for i in range(lhs_arr.size()):
			if not values_equal(lhs_arr[i], rhs_arr[i]):
				return false
		return true
	if lhs_type == TYPE_DICTIONARY and rhs_type == TYPE_DICTIONARY:
		var lhs_dict: Dictionary = lhs
		var rhs_dict: Dictionary = rhs
		if lhs_dict.size() != rhs_dict.size():
			return false
		for key in lhs_dict.keys():
			if not rhs_dict.has(key) or not values_equal(lhs_dict[key], rhs_dict[key]):
				return false
		return true
	return lhs == rhs


static func validate_env_closure(raw_closure: Variant) -> Dictionary:
	var errors: PackedStringArray = PackedStringArray()
	if typeof(raw_closure) != TYPE_DICTIONARY:
		errors.append("envClosure must be a Dictionary.")
		return {"valid": false, "errors": errors}

	var closure: Dictionary = raw_closure
	if to_non_negative_int(closure.get("schemaVersion")) != 1:
		errors.append("envClosure.schemaVersion must be 1.")

	var build_sha: Variant = closure.get("buildSha", "")
	if typeof(build_sha) != TYPE_STRING or String(build_sha).strip_edges().is_empty():
		errors.append("envClosure.buildSha must be a non-empty String.")

	if to_non_negative_int(closure.get("epochMs")) < 0:
		errors.append("envClosure.epochMs must be a non-negative integer.")

	if typeof(closure.get("flags")) != TYPE_DICTIONARY:
		errors.append("envClosure.flags must be a Dictionary.")

	if typeof(closure.get("participants")) != TYPE_ARRAY:
		errors.append("envClosure.participants must be an Array.")

	return {"valid": errors.is_empty(), "errors": errors}


static func encode_wire_envelope(
	msg_type: String,
	seq: int,
	payload: Dictionary,
	room_id: String = ""
) -> String:
	var envelope: Dictionary = {
		"v": WIRE_VERSION,
		"type": msg_type,
		"seq": seq,
		"payload": payload,
	}
	if not room_id.is_empty():
		envelope["roomId"] = room_id
	return JSON.stringify(envelope)


static func decode_wire_envelope(raw_json: String) -> Dictionary:
	var errors: PackedStringArray = PackedStringArray()
	var parsed: Variant = JSON.parse_string(raw_json)
	if typeof(parsed) != TYPE_DICTIONARY:
		errors.append("Wire envelope must parse to a JSON object.")
		return {"valid": false, "envelope": {}, "errors": errors}

	var envelope: Dictionary = parsed
	var wire_ver: String = String(envelope.get("v", ""))
	if not is_compatible_wire_version(wire_ver):
		errors.append("Unsupported wire version '%s' (expected '%s')." % [wire_ver, WIRE_VERSION])

	var msg_type: String = String(envelope.get("type", ""))
	if msg_type.is_empty():
		errors.append("Wire envelope missing 'type'.")

	var seq_val: int = to_non_negative_int(envelope.get("seq"))
	if seq_val < 0:
		errors.append("Wire envelope 'seq' must be a non-negative integer.")
	else:
		envelope["seq"] = seq_val

	if typeof(envelope.get("payload")) != TYPE_DICTIONARY:
		errors.append("Wire envelope 'payload' must be a Dictionary.")

	return {
		"valid": errors.is_empty(),
		"envelope": envelope,
		"errors": errors,
	}


static func parse_replay_tape_ndjson(ndjson: String) -> Dictionary:
	var errors: PackedStringArray = PackedStringArray()
	var records: Array[Dictionary] = []
	var header: Dictionary = {}
	var prev_seq: int = -1

	var lines: PackedStringArray = ndjson.split("\n")
	for idx in range(lines.size()):
		var line_num: int = idx + 1
		var trimmed: String = lines[idx].strip_edges()
		if trimmed.is_empty() or trimmed.begins_with("#"):
			continue

		var parsed: Variant = JSON.parse_string(trimmed)
		if typeof(parsed) != TYPE_DICTIONARY:
			errors.append("Line %d: invalid JSON object." % line_num)
			continue

		var rec: Dictionary = parsed
		var rec_type: String = String(rec.get("recordType", ""))
		if records.is_empty():
			if rec_type != "header":
				errors.append("Line %d: first record must have recordType 'header'." % line_num)
				continue
			var wire_ver: String = String(rec.get("wireVersion", ""))
			if not is_compatible_wire_version(wire_ver):
				errors.append("Line %d: unsupported replay wireVersion '%s'." % [line_num, wire_ver])
			var closure_check: Dictionary = validate_env_closure(rec.get("envClosure"))
			if not bool(closure_check.get("valid", false)):
				for err in closure_check.get("errors", PackedStringArray()):
					errors.append("Line %d: %s" % [line_num, String(err)])
			header = rec
			records.append(rec)
			continue

		if rec_type == "header":
			errors.append("Line %d: duplicate 'header' record." % line_num)
			continue

		var seq_val: int = to_non_negative_int(rec.get("seq"))
		var tick_val: int = to_non_negative_int(rec.get("tick"))
		if seq_val <= prev_seq:
			errors.append("Line %d: record seq (%d) must increase strictly after %d." % [line_num, seq_val, prev_seq])
			continue
		if tick_val < 0:
			errors.append("Line %d: record tick must be a non-negative integer." % line_num)
			continue

		rec["seq"] = seq_val
		rec["tick"] = tick_val
		prev_seq = seq_val
		records.append(rec)

	if records.is_empty() and errors.is_empty():
		errors.append("Replay tape is empty.")

	return {
		"valid": errors.is_empty() and not header.is_empty(),
		"header": header,
		"records": records,
		"errors": errors,
	}
