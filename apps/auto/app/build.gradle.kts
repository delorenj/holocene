plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val releaseKeystorePath = providers.environmentVariable("HOLOCENE_AUTO_RELEASE_KEYSTORE")
val releaseKeystorePassword = providers.environmentVariable("HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD")
val releaseKeyAlias = providers.environmentVariable("HOLOCENE_AUTO_RELEASE_KEY_ALIAS")
val releaseKeyPassword = providers.environmentVariable("HOLOCENE_AUTO_RELEASE_KEY_PASSWORD")
val releaseSigningInputs = listOf(
    releaseKeystorePath,
    releaseKeystorePassword,
    releaseKeyAlias,
    releaseKeyPassword,
)
val releaseSigningConfigured = releaseSigningInputs.all { it.isPresent && it.get().isNotBlank() }

// HOLOC-73: the per-device credential for native-host consumers of private Holocene endpoints
// (the agent-session digest read first, the Wingman session-focus routes next). It is injected at
// build time from the environment (the hub adapter reads it through op-router), never committed,
// and reaches only native Kotlin through BuildConfig. Unset means empty, so CI and plain debug
// builds still build and the live reads simply stay off.
val deviceId = providers.environmentVariable("HOLOCENE_AUTO_DEVICE_ID").orElse("holocene-auto").get().trim()
val deviceSecret = providers.environmentVariable("HOLOCENE_AUTO_DEVICE_SECRET").orElse("").get().trim()
if (deviceSecret.isNotEmpty()) {
    // Fail without echoing the value: it must never reach a Gradle log.
    if (!Regex("[A-Za-z0-9._~+/=-]{32,256}").matches(deviceSecret)) {
        throw GradleException("HOLOCENE_AUTO_DEVICE_SECRET is set but is not a 32-256 character token")
    }
    if (!Regex("[a-z0-9][a-z0-9-]{0,62}").matches(deviceId)) {
        throw GradleException("HOLOCENE_AUTO_DEVICE_ID must be a lowercase device id such as holocene-auto")
    }
}

android {
    namespace = "sh.delo.holocene.auto"
    compileSdk = 35
    buildToolsVersion = "35.0.0"
    useLibrary("android.car")
    defaultConfig {
        applicationId = "io.automaticai.holocene"
        minSdk = 32
        targetSdk = 35
        versionCode = 24
        // HOLOC-82 adoption normalizes the suffix explicitly; no numeric version/code bump.
        versionName = "0.2.22"
        testInstrumentationRunner = "android.test.InstrumentationTestRunner"
        buildConfigField("String", "DEVICE_ID", "\"${if (deviceSecret.isEmpty()) "" else deviceId}\"")
        buildConfigField("String", "DEVICE_SECRET", "\"$deviceSecret\"")
    }
    buildFeatures {
        buildConfig = true
    }
    signingConfigs {
        create("release") {
            if (releaseSigningConfigured) {
                storeFile = File(releaseKeystorePath.get())
                storePassword = releaseKeystorePassword.get()
                keyAlias = releaseKeyAlias.get()
                keyPassword = releaseKeyPassword.get()
            }
        }
    }
    buildTypes {
        getByName("release") {
            isMinifyEnabled = false
            signingConfig = if (releaseSigningConfigured) signingConfigs.getByName("release") else null
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    lint {
        abortOnError = true
    }
}

dependencies {
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    testImplementation("junit:junit:4.13.2")
}

// The JVM Summary integration test executes the real page controller. JS edits must invalidate
// Gradle's test cache just like Kotlin edits, or a green cached run would not cover the candidate.
tasks.withType<Test>().configureEach {
    inputs.files(
        file("../../agent-pad/src/wingman-summary.ts"),
        file("../../agent-pad/tests/wingman-summary-native-probe.mjs"),
    ).withPropertyName("wingmanSummaryWebContract")
}

val verifyReleaseSigning = tasks.register("verifyReleaseSigning") {
    doLast {
        val missing = listOf(
            "HOLOCENE_AUTO_RELEASE_KEYSTORE" to releaseKeystorePath,
            "HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD" to releaseKeystorePassword,
            "HOLOCENE_AUTO_RELEASE_KEY_ALIAS" to releaseKeyAlias,
            "HOLOCENE_AUTO_RELEASE_KEY_PASSWORD" to releaseKeyPassword,
        )
            .filter { it.second.orNull.isNullOrBlank() }
            .map { it.first }
        if (missing.isNotEmpty()) {
            throw GradleException(
                "Release signing is incomplete. Missing: ${missing.joinToString(", ")}. " +
                    "Run mise run auto:hub-apk from the repository root.",
            )
        }
        val keystore = File(releaseKeystorePath.get())
        if (!keystore.isAbsolute) {
            throw GradleException("HOLOCENE_AUTO_RELEASE_KEYSTORE must be an absolute path.")
        }
        if (!keystore.isFile) {
            throw GradleException("HOLOCENE_AUTO_RELEASE_KEYSTORE does not exist: $keystore")
        }
    }
}

listOf("assembleRelease", "bundleRelease").forEach { taskName ->
    tasks.matching { it.name == taskName }.configureEach {
        dependsOn(verifyReleaseSigning)
    }
}
