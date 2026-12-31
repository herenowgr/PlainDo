// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.content.res.ColorStateList
import android.os.Bundle
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.SeekBar
import android.widget.TextView
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding

/** Background opacity of one Overview widget, shown over the wallpaper it will sit on. */
class OverviewWidgetSettings : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setResult(Activity.RESULT_CANCELED)
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val provider = AppWidgetManager.getInstance(this).getAppWidgetInfo(id)?.provider
        if (provider != ComponentName(this, OverviewWidget::class.java)) { finish(); return }

        setContentView(R.layout.widget_settings)
        val panel = findViewById<View>(R.id.widget_settings_panel)
        val edge = dp(24)
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.widget_settings)) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.updatePadding(left = bars.left, top = bars.top, right = bars.right)
            panel.updatePadding(bottom = bars.bottom + edge)
            insets
        }

        val colors = OverviewWidget.panelColors(this)
        panel.backgroundTintList = ColorStateList.valueOf(colors.surface)
        ViewCompat.setAccessibilityHeading(findViewById(R.id.widget_settings_title), true)
        for (view in listOf(R.id.widget_settings_title, R.id.widget_settings_label)) findViewById<TextView>(view).setTextColor(colors.text)
        val value = findViewById<TextView>(R.id.widget_settings_value).apply { setTextColor(colors.muted) }
        val slider = findViewById<SeekBar>(R.id.widget_settings_opacity).apply {
            progressTintList = ColorStateList.valueOf(colors.link)
            progressBackgroundTintList = ColorStateList.valueOf(colors.muted)
            thumbTintList = ColorStateList.valueOf(colors.link)
        }
        val preview = findViewById<FrameLayout>(R.id.widget_settings_preview)
        // The preview only shows the result.
        preview.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        fun show() {
            val opacity = slider.progress * STEP
            value.text = "$opacity%"
            ViewCompat.setStateDescription(slider, "$opacity%")
            preview.removeAllViews()
            preview.addView(OverviewWidget.build(this, Float.POSITIVE_INFINITY, PREVIEW_HEIGHT, opacity).apply(applicationContext, preview),
                FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(PREVIEW_HEIGHT)))
        }
        slider.progress = savedInstanceState?.getInt("opacity") ?: (OverviewWidget.opacity(this, id) / STEP)
        show()
        slider.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(bar: SeekBar, progress: Int, fromUser: Boolean) = show()
            override fun onStartTrackingTouch(bar: SeekBar) = Unit
            override fun onStopTrackingTouch(bar: SeekBar) = Unit
        })
        findViewById<Button>(R.id.widget_settings_done).apply {
            // The primary button of the design system.
            backgroundTintList = ColorStateList.valueOf(0xFF245CAA.toInt())
            setTextColor(0xFFFFFFFF.toInt())
            setOnClickListener {
                OverviewWidget.setOpacity(this@OverviewWidgetSettings, id, slider.progress * STEP)
                setResult(Activity.RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id))
                finish()
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        findViewById<SeekBar>(R.id.widget_settings_opacity)?.let { outState.putInt("opacity", it.progress) }
    }

    private fun dp(value: Int) =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()

    private companion object {
        const val STEP = 5
        const val PREVIEW_HEIGHT = 204
    }
}
