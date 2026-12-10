plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.gottaegbert.vocalflow.tv"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.gottaegbert.vocalflow.tv"
        minSdk = 24
        targetSdk = 34
        versionCode = 17
        versionName = "0.9.6"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Prototype builds are signed with the local debug key so they install over each other.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    testOptions {
        unitTests.all { it.testLogging { showStandardStreams = true } }
    }
    lint {
        checkReleaseBuilds = false
    }
}

dependencies {
    val media3 = "1.5.1"
    implementation("androidx.media3:media3-exoplayer:$media3")
    implementation("androidx.media3:media3-datasource:$media3")
    implementation("androidx.media3:media3-extractor:$media3")
    implementation("androidx.media3:media3-ui:$media3")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    // Draws the QR code a phone scans to open the song request page.
    implementation("com.google.zxing:core:3.5.3")
    testImplementation("junit:junit:4.13.2")
}
