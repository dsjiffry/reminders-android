package com.shehan.reminders;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.UnrecoverableKeyException;

import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

// JS side: window.Capacitor.Plugins.SyncSecret (see js/sync.js).
// Stores the sync password and the GitHub access token, each encrypted with its own key that
// lives in the Android Keystore. The keys never leave the device and are not part of backups,
// so a backup restored onto another phone cannot decrypt anything; the user types both again there.
// The prefs file (sync_secret) is also excluded from backups (see res/xml/backup_rules.xml and
// data_extraction_rules.xml).
@CapacitorPlugin(name = "SyncSecret")
public class SyncSecretPlugin extends Plugin {

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String PREFS = "sync_secret";
    private static final String TRANSFORM = "AES/GCM/NoPadding";

    // One slot per secret: its own Keystore key and its own two prefs entries.
    // The password slot keeps the names of earlier versions, so saved passwords stay readable.
    private static final String[] PASSWORD = {"reminders_sync_password", "ciphertext", "iv"};
    private static final String[] TOKEN = {"reminders_sync_token", "token_ciphertext", "token_iv"};

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // The key for this slot. With create = false a missing alias returns null and nothing is generated: the
    // Keystore can answer "no such key" during a temporary error, and a new key would make the good ciphertext
    // unreadable for ever. Only saving a value (create = true) may generate a key.
    private SecretKey keystoreKey(String alias, boolean create) throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(alias)) {
            return (SecretKey) ks.getKey(alias, null);
        }
        if (!create) return null;
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        gen.init(new KeyGenParameterSpec.Builder(alias,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return gen.generateKey();
    }

    // commit(), not apply(): the caller must know the value really reached the file before it deletes any
    // older copy. A failed write throws, so the call is rejected.
    private void saveSlot(String[] slot, String value) throws Exception {
        Cipher cipher = Cipher.getInstance(TRANSFORM);
        cipher.init(Cipher.ENCRYPT_MODE, keystoreKey(slot[0], true));
        byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        boolean written = prefs().edit()
            .putString(slot[1], Base64.encodeToString(encrypted, Base64.NO_WRAP))
            .putString(slot[2], Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
            .commit();
        if (!written) throw new IOException("the preferences file could not be written");
    }

    private boolean removeSlot(String[] slot) {
        return prefs().edit().remove(slot[1]).remove(slot[2]).commit();
    }

    // Returns the saved value, or null when none exists or the Keystore key is gone (for example
    // after a restore onto another phone). Throws for anything else (Keystore busy, early boot):
    // that is not proof the value is lost, so nothing is changed and the caller may try again later.
    private String loadSlot(String[] slot) throws Exception {
        String ciphertext = prefs().getString(slot[1], null);
        String iv = prefs().getString(slot[2], null);
        if (ciphertext == null || iv == null) return null;
        try {
            SecretKey key = keystoreKey(slot[0], false);
            if (key == null) return null; // no key to decrypt with; the prefs are left alone
            Cipher cipher = Cipher.getInstance(TRANSFORM);
            cipher.init(Cipher.DECRYPT_MODE, key,
                new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
            byte[] plain = cipher.doFinal(Base64.decode(ciphertext, Base64.NO_WRAP));
            return new String(plain, StandardCharsets.UTF_8);
        } catch (UnrecoverableKeyException | AEADBadTagException e) {
            // The key is permanently unusable or does not match the ciphertext (for example after a restore):
            // forget the stale copy so the user is asked again. Only this slot, never the other secret.
            removeSlot(slot);
            return null;
        } catch (IllegalArgumentException e) {
            // Damaged base64 in the prefs: also unusable, so drop it.
            removeSlot(slot);
            return null;
        }
    }

    private void storeSlot(PluginCall call, String[] slot, String param, String what) {
        String value = call.getString(param);
        if (value == null || value.isEmpty()) {
            call.reject("No " + what + " to save");
            return;
        }
        try {
            saveSlot(slot, value);
            call.resolve();
        } catch (Exception e) {
            // Never put the value in the message, only the reason.
            call.reject("Could not save the " + what + ": " + e.getMessage());
        }
    }

    private void loadSlot(PluginCall call, String[] slot, String param, String what) {
        JSObject ret = new JSObject();
        try {
            String value = loadSlot(slot);
            if (value != null) ret.put(param, value);
        } catch (Exception e) {
            call.reject("Could not read the saved " + what + ": " + e.getMessage());
            return;
        }
        call.resolve(ret);
    }

    private void clearSlot(PluginCall call, String[] slot, String what) {
        if (removeSlot(slot)) call.resolve();
        else call.reject("Could not remove the saved " + what);
    }

    // Saves the password. Rejects when no password is given.
    @PluginMethod
    public void store(PluginCall call) {
        storeSlot(call, PASSWORD, "password", "sync password");
    }

    // Resolves { password } with the saved password, or { password: undefined } when none
    // exists or the Keystore key is gone.
    @PluginMethod
    public void load(PluginCall call) {
        loadSlot(call, PASSWORD, "password", "sync password");
    }

    @PluginMethod
    public void clear(PluginCall call) {
        clearSlot(call, PASSWORD, "sync password");
    }

    // Same three calls for the GitHub access token.
    @PluginMethod
    public void storeToken(PluginCall call) {
        storeSlot(call, TOKEN, "token", "GitHub token");
    }

    @PluginMethod
    public void loadToken(PluginCall call) {
        loadSlot(call, TOKEN, "token", "GitHub token");
    }

    @PluginMethod
    public void clearToken(PluginCall call) {
        clearSlot(call, TOKEN, "GitHub token");
    }
}
