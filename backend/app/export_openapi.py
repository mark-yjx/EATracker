import json  # pragma: no cover

from app.main import create_app  # pragma: no cover

if __name__ == "__main__":  # pragma: no cover
    print(json.dumps(create_app().openapi(), indent=2))
