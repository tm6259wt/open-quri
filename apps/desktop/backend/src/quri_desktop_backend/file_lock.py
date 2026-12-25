"""開いたファイルの排他ロックを、OS の仕組みの違いによらず同じ形で取る"""

import sys

if sys.platform == "win32":
    import msvcrt

    def try_lock(descriptor: int) -> None:
        """待たずにロックを取る。ほかが持っていれば BlockingIOError。閉じるかプロセスが終わると外れる"""
        try:
            msvcrt.locking(descriptor, msvcrt.LK_NBLCK, 1)
        except PermissionError as error:
            # Unix の flock と同じ例外にそろえ、呼び出し側を OS で分けない
            raise BlockingIOError(*error.args) from None

else:
    import fcntl

    def try_lock(descriptor: int) -> None:
        """待たずにロックを取る。ほかが持っていれば BlockingIOError。閉じるかプロセスが終わると外れる"""
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
