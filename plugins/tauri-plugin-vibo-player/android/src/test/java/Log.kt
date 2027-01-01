@file:JvmName("Log")

package android.util

/** Stands in for Android's own, which only throws in a unit test. */
fun e(tag: String, msg: String, tr: Throwable): Int {
    System.err.println("$tag: $msg: $tr")
    return 0
}
