package com.alex.viboplr.menu

import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.text.TextUtils
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginManager

@InvokeArg
class MenuItemArg {
    lateinit var id: String
    lateinit var label: String
    var disabled: Boolean = false
}

@InvokeArg
class ShowArgs {
    var title: String = ""
    var subtitle: String? = null
    var items: Array<MenuItemArg> = emptyArray()
}

/**
 * A bottom sheet of actions for one thing (a track, an album, an artist):
 * the native menu the long press and the More button open. Answers with the
 * picked item's id, or null when the sheet is dismissed (back, a tap above
 * it, or swiping it away). Drawn in code in the app's colours, so it needs no
 * theme or Material dependency.
 */
@TauriPlugin
class MenuPlugin(private val firstActivity: Activity) : Plugin(firstActivity) {
    private companion object {
        const val TAG = "ViboMenu"
        const val SURFACE = 0xFF1A1C22.toInt()
        const val TEXT = 0xFFECEDEF.toInt()
        const val MUTED = 0xFFA3A7B0.toInt()
        const val LINE = 0xFF2A2D35.toInt()
        const val PRESSED = 0x33FFFFFF
    }

    /** The activity on screen. The one the plugin was made with is gone once the
     *  user backs out of the app and opens it again in the same process, and
     *  a sheet can't be shown on it. */
    private val activity: Activity
        get() = PluginManager.activity ?: firstActivity

    private var open: Dialog? = null

    private fun dp(v: Float): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, activity.resources.displayMetrics).toInt()

    @Command
    fun show(invoke: Invoke) {
        val args = invoke.parseArgs(ShowArgs::class.java)
        activity.runOnUiThread {
            try {
                // One sheet at a time: a second long press replaces the first.
                open?.dismiss()
                open = build(args, invoke)
                open?.show()
                activity.window.decorView.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            } catch (ex: Exception) {
                Log.e(TAG, "showing the menu failed", ex)
                invoke.reject("showing the menu failed: ${ex.message}")
            }
        }
    }

    private fun build(args: ShowArgs, invoke: Invoke): Dialog {
        var answered = false
        fun answer(id: String?) {
            if (answered) return
            answered = true
            val o = JSObject()
            o.put("id", id)
            invoke.resolve(o)
        }

        val dialog = Dialog(activity)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)

        val sheet = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(8f), 0, dp(12f))
            background = GradientDrawable().apply {
                setColor(SURFACE)
                val r = dp(20f).toFloat()
                cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
            }
        }
        // The grab handle.
        sheet.addView(View(activity).apply {
            background = GradientDrawable().apply {
                setColor(LINE)
                cornerRadius = dp(2f).toFloat()
            }
        }, LinearLayout.LayoutParams(dp(36f), dp(4f)).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            bottomMargin = dp(10f)
        })

        if (args.title.isNotEmpty()) {
            sheet.addView(text(args.title, 17f, TEXT, bold = true).apply { setPadding(dp(20f), dp(4f), dp(20f), 0) })
        }
        args.subtitle?.takeIf { it.isNotEmpty() }?.let {
            sheet.addView(text(it, 14f, MUTED, bold = false).apply { setPadding(dp(20f), dp(2f), dp(20f), 0) })
        }
        if (args.title.isNotEmpty() || !args.subtitle.isNullOrEmpty()) {
            sheet.addView(View(activity).apply { setBackgroundColor(LINE) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1).apply {
                topMargin = dp(12f)
                bottomMargin = dp(4f)
            })
        }

        val list = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        for (item in args.items) {
            val row = text(item.label, 16f, if (item.disabled) MUTED else TEXT, bold = false).apply {
                minHeight = dp(52f)
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(20f), 0, dp(20f), 0)
                isEnabled = !item.disabled
                alpha = if (item.disabled) 0.5f else 1f
                background = RippleDrawable(ColorStateList.valueOf(PRESSED), null, ColorDrawable(Color.WHITE))
                contentDescription = item.label
                setOnClickListener {
                    answer(item.id)
                    dialog.dismiss()
                }
            }
            list.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        sheet.addView(ScrollView(activity).apply { addView(list) })

        dialog.setContentView(sheet)
        dialog.setCanceledOnTouchOutside(true)
        dialog.setOnDismissListener {
            if (open === dialog) open = null
            answer(null)
        }
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setGravity(Gravity.BOTTOM)
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            setWindowAnimations(android.R.style.Animation_InputMethod)
            addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setDimAmount(0.5f)
        }
        return dialog
    }

    private fun text(s: String, sizeSp: Float, color: Int, bold: Boolean): TextView =
        TextView(activity).apply {
            text = s
            setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
            setTextColor(color)
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            if (bold) typeface = Typeface.DEFAULT_BOLD
        }

    override fun onDestroy() {
        open?.dismiss()
        open = null
        super.onDestroy()
    }
}
