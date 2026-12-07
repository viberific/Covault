package com.covault.app;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Rect;
import android.util.Base64;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

/**
 * Reading the words on a photographed receipt, on the phone.
 *
 * The photo never leaves the device for this: ML Kit's text recogniser runs
 * locally, through Google Play services, which fetches its model once (the
 * manifest asks for it at install time). Until that model has arrived, or on a
 * phone without Play services, this answers `available: false` and the app
 * simply asks the person to type the purchase in — the receipt is still
 * attached either way.
 *
 * Only the text and where each line sat on the page are returned. Working out
 * which line is the total, the date and the shop is done in TypeScript
 * (app/lib/receipts/receiptParse.ts), where it can be tested.
 */
@CapacitorPlugin(name = "CovaultReceipt")
public class CovaultReceiptPlugin extends Plugin {

    private static final String TAG = "CovaultReceiptPlugin";

    private TextRecognizer recognizer;

    private TextRecognizer recognizer() {
        if (recognizer == null) {
            recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
        }
        return recognizer;
    }

    /**
     * Read a JPEG handed over as base64. Resolves with the lines found, or with
     * `available: false` when the recogniser could not run; never rejects for
     * an unreadable receipt, which is an ordinary outcome.
     */
    @PluginMethod
    public void readText(PluginCall call) {
        String data = call.getString("image");
        if (data == null || data.isEmpty()) {
            call.reject("No image");
            return;
        }
        Bitmap bitmap;
        try {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
        } catch (IllegalArgumentException e) {
            call.reject("Not an image");
            return;
        }
        if (bitmap == null) {
            call.reject("Not an image");
            return;
        }

        InputImage image = InputImage.fromBitmap(bitmap, 0);
        try {
            recognizer().process(image)
                .addOnSuccessListener(text -> call.resolve(linesOf(text)))
                .addOnFailureListener(e -> {
                    // Most often the model has not been downloaded yet.
                    Log.w(TAG, "text recognition unavailable", e);
                    JSObject result = new JSObject();
                    result.put("available", false);
                    result.put("lines", new JSArray());
                    call.resolve(result);
                });
        } catch (RuntimeException e) {
            Log.w(TAG, "text recognition failed to start", e);
            JSObject result = new JSObject();
            result.put("available", false);
            result.put("lines", new JSArray());
            call.resolve(result);
        }
    }

    private static JSObject linesOf(Text text) {
        JSArray lines = new JSArray();
        for (Text.TextBlock block : text.getTextBlocks()) {
            for (Text.Line line : block.getLines()) {
                Rect box = line.getBoundingBox();
                JSObject l = new JSObject();
                l.put("text", line.getText());
                l.put("top", box != null ? box.top : 0);
                l.put("bottom", box != null ? box.bottom : 0);
                l.put("left", box != null ? box.left : 0);
                lines.put(l);
            }
        }
        JSObject result = new JSObject();
        result.put("available", true);
        result.put("lines", lines);
        return result;
    }

    @Override
    protected void handleOnDestroy() {
        if (recognizer != null) {
            recognizer.close();
            recognizer = null;
        }
        super.handleOnDestroy();
    }
}
