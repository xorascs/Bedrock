package app.bedrock;

import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;

/**
 * Lightweight native Quick Capture overlay launched from the home-screen widget or app shortcut.
 * Captures notes instantly without booting WebView and triggers WorkManager background sync.
 */
public class QuickCaptureActivity extends AppCompatActivity {

    public static final String EXTRA_TARGET = "target";
    private String target = "inbox";
    private TextView btnInbox;
    private TextView btnDaily;
    private EditText input;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_quick_capture);

        btnInbox = findViewById(R.id.qc_target_inbox);
        btnDaily = findViewById(R.id.qc_target_daily);
        input = findViewById(R.id.qc_input);
        View backdrop = findViewById(R.id.qc_backdrop);
        View cancel = findViewById(R.id.qc_cancel);
        View save = findViewById(R.id.qc_save);

        applyIntent(getIntent());

        backdrop.setOnClickListener(v -> finish());
        cancel.setOnClickListener(v -> finish());
        btnInbox.setOnClickListener(v -> selectTarget("inbox"));
        btnDaily.setOnClickListener(v -> selectTarget("daily"));
        save.setOnClickListener(v -> submit());
        input.requestFocus();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        applyIntent(intent);
    }

    private void applyIntent(Intent intent) {
        String requested = intent != null ? intent.getStringExtra(EXTRA_TARGET) : null;
        selectTarget("daily".equals(requested) ? "daily" : "inbox");
    }

    private void selectTarget(String next) {
        target = next;
        boolean daily = "daily".equals(target);
        btnInbox.setBackgroundResource(daily ? R.drawable.widget_pill : R.drawable.widget_accent_pill);
        btnInbox.setTextColor(ContextCompat.getColor(this, daily ? R.color.bedrock_text : R.color.bedrock_on_accent));
        btnDaily.setBackgroundResource(daily ? R.drawable.widget_accent_pill : R.drawable.widget_pill);
        btnDaily.setTextColor(ContextCompat.getColor(this, daily ? R.color.bedrock_on_accent : R.color.bedrock_text));
    }

    private void submit() {
        String text = input.getText() != null ? input.getText().toString().trim() : "";
        if (text.isEmpty()) {
            finish();
            return;
        }
        QuickCaptureStore.addCapture(this, text, target);
        Toast.makeText(this, R.string.qc_saved, Toast.LENGTH_SHORT).show();
        finish();
    }
}
