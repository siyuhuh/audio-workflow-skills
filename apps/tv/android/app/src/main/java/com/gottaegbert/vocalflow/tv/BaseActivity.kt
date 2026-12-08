package com.gottaegbert.vocalflow.tv

import android.app.Activity
import android.content.Context
import android.content.res.Configuration
import kotlin.math.max

/**
 * Lays every screen out on a 960dp-wide canvas, whatever density the TV reports, so sizes in the
 * layouts mean the same share of the screen on every set.
 */
abstract class BaseActivity : Activity() {
    override fun attachBaseContext(newBase: Context) {
        val metrics = newBase.resources.displayMetrics
        val config = Configuration(newBase.resources.configuration)
        config.densityDpi = max(metrics.widthPixels, metrics.heightPixels) * 160 / 960
        config.fontScale = 1f
        super.attachBaseContext(newBase.createConfigurationContext(config))
    }
}
