"""pnpm dev の事前チェック: demo-api を起動できる設定と教材索引がそろっているかを確かめる

scripts/dev.sh が apps/demo-api で実行する。サーバと同じ AgentSettings と validate_settings で
環境変数と .env を読むので、.env の解釈（行末コメント・引用符など）がサーバと食い違わない。

そろっていれば LLM_PROVIDER の値を標準出力に出して 0 を返す。足りなければ、設定方法の
案内を標準出力に出して 1 を返す。
"""

import sys
from pathlib import Path

# scripts/ から直接実行できるよう、apps/demo-api をパスに追加する
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from pydantic import ValidationError  # noqa: E402

from src.config import AgentSettings  # noqa: E402
from src.main import validate_settings  # noqa: E402


def main() -> int:
    try:
        settings = AgentSettings()
    except ValidationError as e:
        for error in e.errors():
            field = ".".join(str(part) for part in error["loc"]).upper()
            print(f"{field}: {error['msg']}")
        return 1
    missing = False
    try:
        validate_settings(settings)
    except RuntimeError as e:
        print(e)
        missing = True
    if not Path(settings.index_db_path).is_file():
        print(
            f"教材索引が見つかりません: {settings.index_db_path}（apps/demo-api/README.md の手順で生成）"
        )
        missing = True
    if missing:
        return 1
    print(settings.llm_provider)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
