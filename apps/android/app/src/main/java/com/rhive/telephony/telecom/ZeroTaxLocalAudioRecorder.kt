package com.rhive.telephony.telecom

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Log
import androidx.core.content.ContextCompat
import com.rhive.telephony.data.RecordingUploadWorker
import com.rhive.telephony.data.RhiveApiClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Pure-Kotlin 44-byte standard RIFF/WAVE header builder (16kHz, 16-bit PCM, mono)
 * used by [ZeroTaxLocalAudioRecorder] so Twilio recording remains strictly `$0.00/min`.
 */
object WavHeaderBuilder {
    const val HEADER_SIZE_BYTES = 44

    fun buildHeader(
        pcmDataSizeBytes: Long,
        sampleRateHz: Int = 16000,
        channels: Int = 1,
        bitsPerSample: Int = 16
    ): ByteArray {
        val safeDataSize = pcmDataSizeBytes.coerceAtLeast(0L)
        val byteRate = sampleRateHz * channels * (bitsPerSample / 8)
        val blockAlign = channels * (bitsPerSample / 8)
        val chunkSize = (36L + safeDataSize).toInt()

        val buffer = ByteBuffer.allocate(HEADER_SIZE_BYTES).order(ByteOrder.LITTLE_ENDIAN)
        buffer.put("RIFF".toByteArray(Charsets.US_ASCII))
        buffer.putInt(chunkSize)
        buffer.put("WAVE".toByteArray(Charsets.US_ASCII))
        buffer.put("fmt ".toByteArray(Charsets.US_ASCII))
        buffer.putInt(16) // PCM fmt subchunk size
        buffer.putShort(1) // AudioFormat = 1 (PCM)
        buffer.putShort(channels.toShort())
        buffer.putInt(sampleRateHz)
        buffer.putInt(byteRate)
        buffer.putShort(blockAlign.toShort())
        buffer.putShort(bitsPerSample.toShort())
        buffer.put("data".toByteArray(Charsets.US_ASCII))
        buffer.putInt(safeDataSize.toInt())
        return buffer.array()
    }
}

/**
 * Zero-Tax Client-Side Local Audio Recorder (`$0.0000/min` Twilio recording cost,
 * `$0.0000/mo` Twilio storage cost).
 *
 * Captures call audio via Android `AudioRecord` (`VOICE_COMMUNICATION`), writes a valid
 * RIFF/WAVE file into app-private cache, streams optional live PCM chunks to `/ws/copilot`,
 * and uploads directly to `POST /api/v2/recordings/upload` -> Google Drive upon call end
 * (with automatic `RecordingUploadWorker` retry if cellular signal drops on a roof).
 */
class ZeroTaxLocalAudioRecorder(
    private val context: Context,
    private val apiClient: RhiveApiClient,
    private val scope: CoroutineScope
) {
    private val recording = AtomicBoolean(false)
    private var captureJob: Job? = null
    private var audioRecord: AudioRecord? = null
    private var outputFile: File? = null
    private var startedAtMs: Long = 0L
    private var activeCallSid: String = ""
    private var activeCallerPhone: String = ""

    fun start(
        callSid: String,
        callerPhone: String,
        onLivePcmChunk: ((ByteArray) -> Unit)? = null
    ): Boolean {
        if (!recording.compareAndSet(false, true)) return true

        val hasPermission = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED

        if (!hasPermission) {
            Log.w(TAG, "RECORD_AUDIO permission not granted; skipping zero-tax local capture")
            recording.set(false)
            return false
        }

        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE_HZ,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(3200)

        val recorder = runCatching {
            @Suppress("MissingPermission")
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                SAMPLE_RATE_HZ,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf * 2
            )
        }.getOrNull()

        if (recorder == null || recorder.state != AudioRecord.STATE_INITIALIZED) {
            Log.w(TAG, "AudioRecord failed to initialize on device")
            recorder?.release()
            recording.set(false)
            return false
        }

        val safeSid = callSid.replace(Regex("[^a-zA-Z0-9_-]"), "_")
        val wavFile = File(context.cacheDir, "rhive_rec_${safeSid}_${System.currentTimeMillis()}.wav")

        activeCallSid = callSid
        activeCallerPhone = callerPhone
        outputFile = wavFile
        audioRecord = recorder
        startedAtMs = System.currentTimeMillis()

        captureJob = scope.launch(Dispatchers.IO) {
            var totalPcmBytes = 0L
            val chunkBuffer = ByteArray(minBuf)
            try {
                RandomAccessFile(wavFile, "rw").use { raf ->
                    // Reserve 44-byte RIFF/WAVE header placeholder
                    raf.write(WavHeaderBuilder.buildHeader(0L, SAMPLE_RATE_HZ, 1, 16))
                    recorder.startRecording()

                    while (isActive && recording.get()) {
                        val readBytes = recorder.read(chunkBuffer, 0, chunkBuffer.size)
                        if (readBytes > 0) {
                            raf.write(chunkBuffer, 0, readBytes)
                            totalPcmBytes += readBytes
                            if (onLivePcmChunk != null) {
                                onLivePcmChunk(chunkBuffer.copyOf(readBytes))
                            }
                        }
                    }

                    // Patch final RIFF/WAVE sizes cleanly
                    raf.seek(0L)
                    raf.write(WavHeaderBuilder.buildHeader(totalPcmBytes, SAMPLE_RATE_HZ, 1, 16))
                }
            } catch (err: Exception) {
                Log.w(TAG, "Zero-tax local audio capture loop error: ${err.message}")
            } finally {
                runCatching { recorder.stop() }
                runCatching { recorder.release() }
                audioRecord = null
            }
        }
        return true
    }

    fun stopAndUpload() {
        if (!recording.compareAndSet(true, false)) return

        val fileToUpload = outputFile
        val callSid = activeCallSid
        val callerPhone = activeCallerPhone
        val durationSec = (((System.currentTimeMillis() - startedAtMs) / 1000L).toInt()).coerceAtLeast(1)
        val jobToJoin = captureJob

        scope.launch(Dispatchers.IO) {
            runCatching { jobToJoin?.join() }
            if (fileToUpload == null || !fileToUpload.exists() || fileToUpload.length() <= WavHeaderBuilder.HEADER_SIZE_BYTES) {
                fileToUpload?.delete()
                return@launch
            }

            try {
                val response = apiClient.uploadWavRecording(
                    callSid = callSid,
                    callerPhone = callerPhone,
                    durationSec = durationSec,
                    wavFile = fileToUpload
                )
                if (response.success) {
                    Log.i(TAG, "Zero-tax recording archived to Google Drive: ${response.recordingDriveUrl}")
                    fileToUpload.delete()
                } else {
                    RecordingUploadWorker.enqueue(context, callSid, callerPhone, durationSec, fileToUpload)
                }
            } catch (err: Exception) {
                Log.w(TAG, "Immediate upload failed (${err.message}); queued WorkManager retry")
                RecordingUploadWorker.enqueue(context, callSid, callerPhone, durationSec, fileToUpload)
            }
        }
    }

    companion object {
        private const val TAG = "ZeroTaxLocalRecorder"
        const val SAMPLE_RATE_HZ = 16000
    }
}
