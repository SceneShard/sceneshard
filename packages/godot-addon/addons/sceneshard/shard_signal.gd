class_name ShardSignal
extends RefCounted
## Strict read-only telemetry and domain-event observer (`addons/sceneshard/`).
## Never mutates caller Dictionaries/Arrays and never touches Godot's global RNG,
## ensuring client telemetry cannot perturb simulation state.

var _max_events: int = 256
var _observations: Array[Dictionary] = []


func _init(max_buffered_events: int = 256) -> void:
	_max_events = maxi(1, max_buffered_events)


func observe(event_name: String, payload: Dictionary = {}, tick: int = -1) -> void:
	if event_name.strip_edges().is_empty():
		return
	var frozen_payload: Dictionary = payload.duplicate(true)
	var record: Dictionary = {
		"event": event_name,
		"tick": tick,
		"data": frozen_payload,
	}
	if _observations.size() >= _max_events:
		_observations.pop_front()
	_observations.append(record)


func count() -> int:
	return _observations.size()


func get_observations() -> Array[Dictionary]:
	var copy: Array[Dictionary] = []
	for item in _observations:
		copy.append(item.duplicate(true))
	return copy


func find_observations(event_name: String) -> Array[Dictionary]:
	var matches: Array[Dictionary] = []
	for item in _observations:
		if String(item.get("event", "")) == event_name:
			matches.append(item.duplicate(true))
	return matches


func clear() -> void:
	_observations.clear()
