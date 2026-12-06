"""Hermes-side bridge, executed inside the installed Hermes container."""

import asyncio
import hashlib
import json
import re
import sys
from pathlib import Path

from hermes_cli.config import get_hermes_home
from hermes_cli.web_models import ConfigUpdate, MemoryProviderConfigUpdate
from hermes_cli.web_routers.config_env import get_config, update_config
from hermes_cli.web_routers.memory_providers import get_memory_provider_config, update_memory_provider_config
from hermes_cli.web_server_config import _schema_with_dynamic_provider_options


SECRET_PATH = re.compile(
    r"(^|[._-])(password|secret|secrets|token|key|api[_-]?key|credential|credentials)([._-]|$)",
    re.I,
)


def contains_secret(value):
    if isinstance(value, dict):
        return any(SECRET_PATH.search(str(key)) or contains_secret(item) for key, item in value.items())
    if isinstance(value, list):
        return any(contains_secret(item) for item in value)
    return False


def revision():
    return hashlib.sha256((Path(get_hermes_home()) / "config.yaml").read_bytes()).hexdigest()


def provider_revision(provider):
    return hashlib.sha256(json.dumps(provider, sort_keys=True).encode()).hexdigest()


def value_at(config, path):
    value = config
    for key in path.split("."):
        if not isinstance(value, dict) or key not in value:
            return None
        value = value[key]
    return value


def set_value(config, path, value):
    parts = path.split(".")
    current = config
    for part in parts[:-1]:
        current = current.setdefault(part, {})
    current[parts[-1]] = value


def check_revision(expected):
    if not isinstance(expected, str) or expected != revision():
        raise ValueError("The Hermes configuration changed; reload before saving.")


def config_snapshot():
    before = revision()
    schema = _schema_with_dynamic_provider_options()
    config = asyncio.run(get_config())
    if before != revision():
        raise ValueError("The Hermes configuration changed while loading; reload.")
    values = {
        key: value_at(config, key)
        for key in schema
        if not SECRET_PATH.search(key) and not contains_secret(value_at(config, key))
    }
    return {"fields": schema, "values": values, "revision": before}


def save_config(payload):
    check_revision(payload.get("revision"))
    changes = payload.get("changes")
    if not isinstance(changes, dict) or not changes:
        raise ValueError("No settings to save.")
    schema = _schema_with_dynamic_provider_options()
    current = asyncio.run(get_config())
    patch = {}
    for path, value in changes.items():
        field = schema.get(path)
        if (not field or SECRET_PATH.search(path) or contains_secret(value_at(current, path))
                or contains_secret(value) or not re.fullmatch(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*", path)):
            raise ValueError("An unsupported or sensitive setting was submitted.")
        if path == "memory.provider" and value:
            raise ValueError("Configure memory providers using their dedicated settings.")
        kind = field.get("type")
        valid = (
            (kind == "boolean" and isinstance(value, bool))
            or (kind == "number" and (value is None or isinstance(value, (int, float)) and not isinstance(value, bool)))
            or (kind == "list" and isinstance(value, list))
            or (kind in ("string", "select") and isinstance(value, str))
        )
        if not valid or (kind == "select" and value not in field.get("options", [])):
            raise ValueError(f"Invalid value for {path}.")
        set_value(patch, path, value)
    check_revision(payload.get("revision"))
    asyncio.run(update_config(ConfigUpdate(config=patch)))
    return {"message": "Hermes configuration saved."}


def provider_config(name):
    schema = _schema_with_dynamic_provider_options()
    if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", name):
        raise ValueError("Invalid memory provider.")
    if name not in schema.get("memory.provider", {}).get("options", []):
        raise ValueError("Memory provider is no longer installed.")
    result = asyncio.run(get_memory_provider_config(name))
    for field in result.get("fields", []):
        if field.get("kind") == "secret":
            field["value"] = ""
    result["revision"] = provider_revision(result)
    return result


def save_provider(payload):
    check_revision(payload.get("revision"))
    name = payload.get("name")
    current = provider_config(name)
    if current["revision"] != payload.get("providerRevision"):
        raise ValueError("The provider configuration changed; reload before saving.")
    fields = current.get("fields")
    values = payload.get("values")
    if not isinstance(fields, list) or not fields:
        raise ValueError("The installed provider did not expose a configuration schema.")
    if not isinstance(values, dict) or any(key not in {f["key"] for f in fields} for key in values):
        raise ValueError("An unsupported provider setting was submitted.")
    check_revision(payload.get("revision"))
    asyncio.run(update_memory_provider_config(name, MemoryProviderConfigUpdate(values=values)))
    return {"message": "Memory provider settings saved."}


def main():
    payload = json.load(sys.stdin)
    operation = payload.get("operation")
    if operation == "load":
        result = config_snapshot()
    elif operation == "save":
        result = save_config(payload)
    elif operation == "provider":
        result = provider_config(payload.get("name"))
    elif operation == "save-provider":
        result = save_provider(payload)
    else:
        raise ValueError("Unsupported Hermes configuration operation.")
    print(json.dumps({"result": result}, allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except ValueError as exc:
        print(json.dumps({"error": str(exc), "status": 409}))
    except Exception:
        print(json.dumps({"error": "Hermes could not complete the configuration operation. Check its installation and logs.", "status": 502}))
