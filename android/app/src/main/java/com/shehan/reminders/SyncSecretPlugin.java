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

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.KeyStoreException;
import java.security.UnrecoverableKeyException;

import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

// JS side: window.Capacitor.Plugins.SyncSecret (see js/sync.js).
// Stores the sync password encrypted with a key that lives in the Android Keystore.
// The key never leaves the device and is not part of backups, so a backup restored
// onto another phone cannot decrypt the password; the user types it again there.
@CapacitorPlugin(name = "SyncSecret")
public class SyncSecretPlugin extends Plugin {

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALIAS = "reminders_sync_password";
    private static final String PREFS = "sync_secret";
    private static final String KEY_CIPHERTEXT = "ciphertext";
    private static final String KEY_IV = "iv";
    private static final String TRANSFORM = "AES/GCM/NoPadding";

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private SecretKey keystoreKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(ALIAS)) {
            return (SecretKey) ks.getKey(ALIAS, null);
        }
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        gen.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return gen.generateKey();
    }

    // Saves the password. Rejects when no password is given.
    @PluginMethod
    public void store(PluginCall call) {
        String password = call.getString("password");
        if (password == null || password.isEmpty()) {
            call.reject("No password to save");
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance(TRANSFORM);
            cipher.init(Cipher.ENCRYPT_MODE, keystoreKey());
            byte[] encrypted = cipher.doFinal(password.getBytes(StandardCharsets.UTF_8));
            prefs().edit()
                .putString(KEY_CIPHERTEXT, Base64.encodeToString(encrypted, Base64.NO_WRAP))
                .putString(KEY_IV, Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                .apply();
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not save the sync password: " + e.getMessage());
        }
    }

    // Resolves { password } with the saved password, or { password: undefined } when none
    // exists or the Keystore key is gone (for example after a restore onto another phone).
    @PluginMethod
    public void load(PluginCall call) {
        String ciphertext = prefs().getString(KEY_CIPHERTEXT, null);
        String iv = prefs().getString(KEY_IV, null);
        JSObject ret = new JSObject();
        if (ciphertext == null || iv == null) {
            call.resolve(ret);
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance(TRANSFORM);
            cipher.init(Cipher.DECRYPT_MODE, keystoreKey(),
                new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
            byte[] plain = cipher.doFinal(Base64.decode(ciphertext, Base64.NO_WRAP));
            ret.put("password", new String(plain, StandardCharsets.UTF_8));
        } catch (UnrecoverableKeyException | KeyStoreException | AEADBadTagException e) {
            // The key is gone or does not match (for example after a restore): forget the
            // stale copy so the user is asked for the password again.
            prefs().edit().clear().apply();
        } catch (Exception e) {
            // Anything else (Keystore busy, early boot) is not proof the password is lost. Keep it.
            call.reject("Could not read the saved password: " + e.getMessage());
            return;
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void clear(PluginCall call) {
        prefs().edit().clear().apply();
        call.resolve();
    }
}
