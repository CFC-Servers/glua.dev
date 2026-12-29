import re
import subprocess
from pathlib import Path

import yaml


def main():
    failed = False

    for path in sorted(Path(".github/actions").rglob("action.y*ml")):
        action = yaml.safe_load(path.read_text(encoding="utf-8"))
        runs = action["runs"]
        if runs["using"] != "composite":
            continue

        for step in runs["steps"]:
            if "run" not in step:
                continue

            shell = step["shell"].split()[0]
            if shell not in {"bash", "sh"}:
                continue

            script = re.sub(r"\$\{\{.*?\}\}", "${ACTIONS_EXPRESSION}", step["run"], flags=re.DOTALL)
            result = subprocess.run(
                ["shellcheck", "--shell", shell, "-"],
                input=f"set -e\n{script}",
                text=True,
                capture_output=True,
            )

            if result.returncode:
                print(f"{path}: {step.get('name', step.get('id', shell))}", flush=True)
                print(result.stdout + result.stderr, end="", flush=True)
                failed = True

    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
