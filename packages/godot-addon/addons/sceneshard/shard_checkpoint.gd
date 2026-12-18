class_name ShardCheckpoint
extends Node
## Explicit game state save, load, and schema-migration hook (`addons/sceneshard/`)
## for reconnect snapshots and local test fixtures.

@export var schema_version: int = 1

var save_callable: Callable = Callable()
var load_callable: Callable = Callable()
var migrate_callable: Callable = Callable()


func save_checkpoint(tick: int) -> Dictionary:
	var state: Dictionary = {}
	if save_callable.is_valid():
		var result: Variant = save_callable.call()
		if typeof(result) == TYPE_DICTIONARY:
			state = (result as Dictionary).duplicate(true)
	else:
		state = _save_state().duplicate(true)

	return {
		"schemaVersion": schema_version,
		"tick": maxi(0, tick),
		"state": state,
	}


func load_checkpoint(checkpoint_envelope: Dictionary) -> bool:
	var from_version: int = ShardProtocol.to_non_negative_int(
		checkpoint_envelope.get("schemaVersion"),
		schema_version
	)
	var raw_state: Variant = checkpoint_envelope.get("state", {})
	if typeof(raw_state) != TYPE_DICTIONARY:
		return false

	var state: Dictionary = (raw_state as Dictionary).duplicate(true)
	if from_version != schema_version:
		if migrate_callable.is_valid():
			var migrated: Variant = migrate_callable.call(from_version, state)
			if typeof(migrated) != TYPE_DICTIONARY:
				return false
			state = (migrated as Dictionary).duplicate(true)
		else:
			state = _migrate_state(from_version, state)
			if state.is_empty() and not (raw_state as Dictionary).is_empty():
				return false

	if load_callable.is_valid():
		var ok: Variant = load_callable.call(state)
		return bool(ok) if typeof(ok) == TYPE_BOOL else true
	return _load_state(state)


func _save_state() -> Dictionary:
	return {}


func _load_state(_state: Dictionary) -> bool:
	return true


func _migrate_state(from_version: int, state: Dictionary) -> Dictionary:
	if from_version == schema_version:
		return state
	return {}
