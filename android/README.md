# Experimental Arcode Android port

This standalone Gradle project uses Kotlin and Jetpack Compose. It is a community prototype for discussion in issue #23. It does not ship the desktop engine or change desktop packaging.

Open this directory as a project in Android Studio. Use JDK 17 and install the SDK platform specified in app/build.gradle.kts. Run these commands from this directory with Bash and a JDK on your PATH.

If your debug signing configuration expects a local debug.keystore, create a throwaway debug key once. Do not commit the key.

~~~sh
if [ ! -e debug.keystore ]; then
  keytool -genkeypair -keystore debug.keystore -storepass android -keypass android -alias androiddebugkey -dname "CN=Android Debug,O=Android,C=US" -keyalg RSA -keysize 2048 -validity 10000
fi
./gradlew :app:testDebugUnitTest :app:assembleDebug
~~~

Test the debug APK on a device before reporting compatibility. No release credentials or CI workflow are included.

Source snapshot: https://github.com/steven6565/Arcode/tree/ef1c2d944b1fda5f0c12b6828cb95643194a4702
