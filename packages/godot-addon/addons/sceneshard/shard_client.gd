class_name ShardClient
extends Node
## Client-side SceneShard room session coordinator (`addons/sceneshard/`).
## Encodes outbound `Pre-1.0` wire envelopes and dispatches inbound room frames.

signal welcome_received(room_id: String, seat: int, role: String, context: ShardContext)
signal iframe_received(tick: int, replicated_world: Dictionary)
signal pframe_received(tick: int, base_tick: int, delta: Dictionary, commands: Array, events: Array)
signal env_patch_received(tick: int, patch: Dictionary)
signal room_error_received(code: String, message: String, retryable: bool)
signal outbound_frame_queued(raw_json: String)

var room_id: String = ""
var assigned_seat: int = -1
var assigned_role: String = ShardProtocol.ROLE_PLAYER
var context: ShardContext = ShardContext.new()

var _outbound_seq: int = 0
var _latest_inbound_seq: int = -1
var _outbound_queue: PackedStringArray = PackedStringArray()


func get_latest_inbound_seq() -> int:
	return _latest_inbound_seq


func queue_hello(build_sha: String, desired_seat: int = -1, access_token: String = "") -> String:
	var payload: Dictionary = {"buildSha": build_sha}
	if desired_seat >= 0:
		payload["seat"] = desired_seat
	if _latest_inbound_seq >= 0:
		payload["reconnectSeq"] = _latest_inbound_seq
	if not access_token.is_empty():
		payload["accessToken"] = access_token
	return _enqueue_outbound("client.hello", payload)


func queue_action(action: String, data: Dictionary = {}, tick: int = -1) -> String:
	var payload: Dictionary = {
		"action": action,
		"data": data.duplicate(true),
	}
	if tick >= 0:
		payload["tick"] = tick
	return _enqueue_outbound("client.action", payload)


func drain_outbound_frames() -> PackedStringArray:
	var drained: PackedStringArray = _outbound_queue.duplicate()
	_outbound_queue.clear()
	return drained


func ingest_raw_frame(raw_json: String) -> bool:
	var decoded: Dictionary = ShardProtocol.decode_wire_envelope(raw_json)
	if not bool(decoded.get("valid", false)):
		return false
	var envelope: Dictionary = decoded.get("envelope", {})
	return ingest_envelope(envelope)


func ingest_envelope(envelope: Dictionary) -> bool:
	var msg_type: String = String(envelope.get("type", ""))
	var seq_val: int = ShardProtocol.to_non_negative_int(envelope.get("seq"))
	var raw_payload: Variant = envelope.get("payload", {})
	if seq_val < 0 or typeof(raw_payload) != TYPE_DICTIONARY:
		return false

	_latest_inbound_seq = maxi(_latest_inbound_seq, seq_val)
	var payload: Dictionary = raw_payload

	match msg_type:
		"room.welcome":
			room_id = String(payload.get("roomId", ""))
			assigned_seat = ShardProtocol.to_non_negative_int(payload.get("seat"), -1)
			assigned_role = String(payload.get("role", ShardProtocol.ROLE_PLAYER))
			var raw_closure: Variant = payload.get("envClosure", {})
			if typeof(raw_closure) == TYPE_DICTIONARY:
				context = ShardContext.from_dict(raw_closure as Dictionary)
			welcome_received.emit(room_id, assigned_seat, assigned_role, context)
			return true

		"room.iframe":
			var tick_val: int = ShardProtocol.to_non_negative_int(payload.get("tick"), 0)
			var world: Dictionary = {}
			if typeof(payload.get("replicatedWorld")) == TYPE_DICTIONARY:
				world = (payload["replicatedWorld"] as Dictionary).duplicate(true)
			iframe_received.emit(tick_val, world)
			return true

		"room.pframe":
			var p_tick: int = ShardProtocol.to_non_negative_int(payload.get("tick"), 0)
			var base_tick: int = ShardProtocol.to_non_negative_int(payload.get("baseTick"), 0)
			var delta: Dictionary = {}
			if typeof(payload.get("delta")) == TYPE_DICTIONARY:
				delta = (payload["delta"] as Dictionary).duplicate(true)
			var commands: Array = []
			if typeof(payload.get("commands")) == TYPE_ARRAY:
				commands = (payload["commands"] as Array).duplicate(true)
			var events: Array = []
			if typeof(payload.get("events")) == TYPE_ARRAY:
				events = (payload["events"] as Array).duplicate(true)
			pframe_received.emit(p_tick, base_tick, delta, commands, events)
			return true

		"room.env_patch":
			var s_tick: int = ShardProtocol.to_non_negative_int(payload.get("tick"), 0)
			var patch: Dictionary = {}
			if typeof(payload.get("patch")) == TYPE_DICTIONARY:
				patch = (payload["patch"] as Dictionary).duplicate(true)
			context.apply_env_patch(patch)
			env_patch_received.emit(s_tick, patch)
			return true

		"room.error":
			var code: String = String(payload.get("code", "UNKNOWN"))
			var message: String = String(payload.get("message", ""))
			var retryable: bool = bool(payload.get("retryable", false))
			room_error_received.emit(code, message, retryable)
			return true

		"room.pong":
			return true

		_:
			return false


func _enqueue_outbound(msg_type: String, payload: Dictionary) -> String:
	var seq: int = _outbound_seq
	_outbound_seq += 1
	var raw_json: String = ShardProtocol.encode_wire_envelope(msg_type, seq, payload, room_id)
	_outbound_queue.append(raw_json)
	outbound_frame_queued.emit(raw_json)
	return raw_json
