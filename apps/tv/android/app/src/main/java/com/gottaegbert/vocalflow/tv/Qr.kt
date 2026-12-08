package com.gottaegbert.vocalflow.tv

import android.graphics.Bitmap
import android.graphics.Color
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter

/** A black-on-white QR code of [text], or null when it cannot be drawn. */
fun qrCode(text: String): Bitmap? = try {
    val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 1))
    val cell = 8
    val size = matrix.width * cell
    val pixels = IntArray(size * size) { i ->
        if (matrix.get(i % size / cell, i / size / cell)) Color.BLACK else Color.WHITE
    }
    Bitmap.createBitmap(pixels, size, size, Bitmap.Config.RGB_565)
} catch (e: Exception) {
    null
}
