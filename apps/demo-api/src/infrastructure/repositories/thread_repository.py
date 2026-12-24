"""会話とユーザー設定を chat.sqlite に保存する

会話の保存は quri-chat-core の実装を使い、demo-api だけが持つユーザー設定をここで足す。
"""

from datetime import UTC, datetime

from quri_chat_core.infrastructure.sqlite_thread_repository import (
    SqliteThreadRepository as CoreSqliteThreadRepository,
)


class SqliteThreadRepository(CoreSqliteThreadRepository):
    """会話と同じ接続とロックで、ユーザー設定も読み書きする"""

    async def get_display_locale(self) -> str:
        """display_locale を返す（デフォルト 'ja'）"""
        return await self._run(self._get_display_locale_sync)

    async def set_display_locale(self, locale: str) -> None:
        return await self._run(self._set_display_locale_sync, locale)

    def _get_display_locale_sync(self) -> str:
        row = self._conn.execute("SELECT display_locale FROM user_settings WHERE id = 1").fetchone()
        return row["display_locale"] if row else "ja"

    def _set_display_locale_sync(self, locale: str) -> None:
        self._conn.execute(
            "UPDATE user_settings SET display_locale = ?, updated_at = ? WHERE id = 1",
            (locale, datetime.now(UTC).isoformat()),
        )
        self._conn.commit()
