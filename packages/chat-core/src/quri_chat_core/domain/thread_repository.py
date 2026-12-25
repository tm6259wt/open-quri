"""ThreadRepository Protocol - スレッド永続化の抽象インターフェース"""

from typing import Protocol

from quri_chat_core.domain.value_objects.message_id import MessageId
from quri_chat_core.domain.value_objects.parent_ref import ParentRef
from quri_chat_core.domain.value_objects.sequence_id import SequenceId
from quri_chat_core.domain.value_objects.thread_id import ThreadId
from quri_chat_core.domain.value_objects.user_id import UserId

from .entities.message import Message
from .entities.sequence import Sequence
from .entities.thread import Thread
from .thread_summary import ThreadSummary
from .trace.trace import Trace
from .value_objects.scope import Scope


class ThreadRepository(Protocol):
    """スレッドリポジトリのProtocol

    Thread集約ルートの永続化を担当。
    Sequence、Messageも含めた一貫性のある保存を保証する。
    """

    async def create_thread(
        self, user_sub: UserId, title: str, scope: Scope | None = None
    ) -> Thread:
        """新しいスレッドを作成する

        Args:
            user_sub: ユーザーの認証識別子（Auth0 sub等）
            title: スレッドのタイトル
            scope: スレッドのスコープ（コースまたは講義）

        Returns:
            作成されたThread（external_id含む）
        """
        ...

    async def get_thread_by_external_id(
        self, external_id: ThreadId, user_sub: UserId
    ) -> Thread | None:
        """外部IDでスレッドを取得する（所有者チェック付き）

        Args:
            external_id: API公開用のUUID
            user_sub: ユーザーの認証識別子（Auth0 sub等）

        Returns:
            Thread、またはスレッドが存在しない・別ユーザーの場合はNone

        Note:
            ``current_leaf_sequence_id`` から ``parent_sequence_id`` を辿る
            root → leaf のアクティブパス上の sequence のみを返し、経路外の兄弟は含めない。
            各 sequence の ``sibling_*`` は、経路外を含む同じ親の全兄弟から導出する。
            ``current_leaf_sequence_id`` が None の場合は sequence のない空スレッドとして返す。
        """
        ...

    async def list_threads_by_user(
        self, user_sub: UserId, limit: int | None = None
    ) -> tuple[ThreadSummary, ...]:
        """ユーザーのスレッド一覧を取得する

        Args:
            user_sub: ユーザーの認証識別子（Auth0 sub等）
            limit: 返却件数の上限。Noneの場合は全件返す

        Returns:
            ThreadSummaryのタプル（新しい順）
        """
        ...

    async def add_sequence_with_messages(
        self,
        thread_external_id: ThreadId,
        messages: tuple[Message, ...],
        trace: Trace | None = None,
        parent: ParentRef | None = None,
    ) -> Sequence:
        """スレッドに新しいシーケンスとメッセージを追加する。

        sequence tree は、すべての第一階層 sequence を子に持つ仮想 root を頂点とする
        （``parent_ref`` モジュール参照）。これにより、第一階層の編集も下位階層と同じく
        「同じ親を持つ兄弟 sequence の作成」として扱える。

        Args:
            thread_external_id: スレッドの外部ID
            messages: 追加するメッセージのタプル（user + assistant、または回答を待つ間の user だけ）
            trace: トレース情報（推論・ツール呼び出しステップを含む）
            parent: 新しい sequence をどの親の下にぶら下げるかの位置指定。
                - None（既定）: アクティブパス末端（thread の current_leaf）を親とする
                  通常の新規送信。新規スレッドの初回はまだ current_leaf が無いため
                  root 直下に作成される（RootParent 指定と同じ結果）。
                - ``RootParent()``: 仮想 root を親として第一階層に新しい sequence を
                  作成する（第一階層＝最初のやりとりの編集で、既存の第一階層 sequence
                  の兄弟バージョンを作る。新規スレッドの初回送信も同一の操作）。
                - ``SequenceParent(sequence_id)``: その sequence を親として新しい子
                  sequence を作成する（第二階層以降の編集）。

        Returns:
            作成されたSequence（external_id含む）。``parent_sequence_id`` を反映する
            （root 直下の場合は None）。同じ親を持つ全兄弟（経路外含む・
            ``created_at, id`` 昇順）から導出した ``sibling_index`` / ``sibling_count`` /
            ``sibling_ids`` も同一トランザクション内で付与する
            （``get_thread_by_external_id`` が同じ sequence について返す値と一致する）。

        Raises:
            ThreadNotFoundError: スレッドが存在しない場合。
                ``SequenceParent`` 指定時は、その sequence が存在しない・当該スレッドに
                属さない場合も同じ（黙ってルート化せず、存在隠蔽のため区別しない）。

        Note:
            この操作は同一トランザクション内で原子的に行われる。

            ``Message.id.value`` が ``UUID(int=0)`` の場合は DB 側で新規 UUID を採番し、
            非ゼロの場合はその値を ``messages.external_id`` として明示 INSERT する。
            SSE の ``start.messageId`` 等で事前生成した UUID を DB まで貫通させ、直後の
            feedback API が同じIDを検索できるようにするためである。

            TODO: ``UUID(int=0)`` をマジック値として利用している点はドメインモデル的に
            望ましくない。将来的には ``Message.id: MessageId | None``（None = DB 採番）
            などの variant に置き換え、採番の意図を型で明示することを検討する。
        """
        ...

    async def update_thread_scope(
        self, external_id: ThreadId, user_sub: UserId, scope: Scope | None
    ) -> None:
        """スレッドのスコープを更新する

        Args:
            external_id: スレッドの外部ID
            user_sub: ユーザーの認証識別子（Auth0 sub等）
            scope: 新しいスコープ（Noneでスコープ解除）

        Raises:
            ThreadNotFoundError: スレッドが存在しないか別ユーザーの場合
        """
        ...

    async def update_thread(
        self,
        external_id: ThreadId,
        user_sub: UserId,
        *,
        scope: Scope | None,
        update_scope: bool,
        title: str | None,
    ) -> None:
        """スレッドの指定されたフィールドを原子的に更新する

        Args:
            external_id: スレッドの外部ID
            user_sub: ユーザーの認証識別子（Auth0 sub等）
            scope: 新しいスコープ。``update_scope`` がFalseの場合は使用しない
            update_scope: スコープを更新対象に含めるか。Trueかつ``scope``がNoneなら解除する
            title: 新しいタイトル。Noneの場合は更新しない

        Raises:
            ThreadNotFoundError: スレッドが存在しないか別ユーザーの場合

        Note:
            複数フィールドを指定した場合は、すべてを更新するか、いずれも更新しない。
        """
        ...

    async def get_message_owned_by(
        self, message_external_id: MessageId, user_sub: UserId
    ) -> Message | None:
        """指定ユーザーが所有するスレッドに属する Message を取得する。

        Args:
            message_external_id: メッセージの外部ID
            user_sub: ユーザーの認証識別子（Auth0 sub等）

        Returns:
            該当 Message。存在しない、もしくは別ユーザーのスレッドに属する場合は None
            （存在隠蔽のため両者を区別しない）。

        Note:
            現行実装は partial reconstruction であり、返却される Message の
            citations / references は常に空タプル・feedback 判定に必要な属性のみ復元する。
            Thread 全体の整合した読み出しが必要な場合は ``get_thread_by_external_id``
            を利用すること。この制約は実装詳細であり、将来フル復元に拡張されうる。
        """
        ...

    async def save_message(self, message: Message, user_sub: UserId) -> None:
        """Thread 集約に属する Message を永続化する（所有権検証付き）。

        Args:
            message: 保存対象の Message
            user_sub: ユーザーの認証識別子（Auth0 sub等）

        Raises:
            MessageNotFoundError: メッセージが存在しない、または別ユーザーのスレッドに属する

        Note:
            現行実装は partial save であり、永続化対象は ``message.feedback`` のみ。
            content / citations / references など他の属性は変更されない。
            この制約は実装詳細であり、将来 Message の他の可変属性が追加された際に
            同メソッドを拡張して対応する想定。
        """
        ...

    async def get_ancestor_path(
        self, thread_external_id: ThreadId, sequence_id: SequenceId, user_sub: UserId
    ) -> tuple[Sequence, ...] | None:
        """指定 sequence から root までの祖先パスを取得する（所有権チェック付き）。

        メッセージ編集（``parent_sequence_id`` 指定）時の文脈構築に使う。編集後の AI 応答は
        「編集対象 sequence の親 → root」を文脈に生成する必要があり、これは表示中の
        アクティブパス（current_leaf → root）とは別経路になりうる（current_leaf 基準で
        組むと、まだ存在しない未来の往復を文脈に含めてしまう）。``parent_sequence_id`` の
        所有権・スレッド所属の検証（存在隠蔽の 404 判定）にも用いる。

        Args:
            thread_external_id: スレッドの外部ID
            sequence_id: 起点となる sequence の外部ID
            user_sub: ユーザーの認証識別子（Auth0 sub等）

        Returns:
            起点 sequence を含み root を先頭とする時系列昇順（root → 起点）の Sequence タプル。
            sequence が存在しない、指定スレッドに属さない、または別ユーザーのスレッドの場合は
            None（存在隠蔽のため区別しない）。root sequence を指定した場合は要素1つの ``(root,)``。
        """
        ...

    async def set_active_sequence(
        self, thread_external_id: ThreadId, sequence_id: SequenceId, user_sub: UserId
    ) -> None:
        """表示中の枝（アクティブパス）を、指定 sequence を通る枝へ切り替える。

        バージョン切替を1原子操作で行う。冪等。

        処理（同一トランザクション）:
            1. 指定 sequence が当該スレッドに属し、呼び出しユーザーの所有であることを検証する。
            2. 指定 sequence から root へ ``parent_sequence_id`` を上向きに辿り、経路上の
               各親の ``active_child_sequence_id`` を「その親の経路上の子」へ更新する
               （最後に開いた子というページ位置の記録）。
            3. 指定 sequence から ``active_child_sequence_id`` を下向きに末端まで辿り、
               その末端を thread の ``current_leaf_sequence_id`` に設定する
               （記録したページ位置の復元）。

        Args:
            thread_external_id: スレッドの外部ID
            sequence_id: 切替先として選んだ sequence の外部ID
            user_sub: ユーザーの認証識別子（Auth0 sub等）

        Raises:
            ThreadNotFoundError: スレッドが存在しない、別ユーザー、または sequence が
                当該スレッドのツリーに属さない場合（存在隠蔽。current_leaf は変更しない）。
        """
        ...
