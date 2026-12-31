// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.app.Activity
import android.content.Intent
import androidx.activity.result.ActivityResult
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import java.util.concurrent.Executor

internal class WebDavPickers(
    private val activity: Activity,
    private val worker: Executor,
    private val attachments: WebDavAttachments,
    private val folder: LocalFolder,
    private val collectionBackup: AndroidCollectionBackup,
    private val launch: (Invoke, Intent, String) -> Unit,
) {
    fun attachmentPicked(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            invoke.resolve(JSObject())
            return
        }
        worker.execute {
            try { invoke.resolve(attachments.pick(uri, invoke.parseArgs(DavArgs::class.java))) }
            catch (error: Exception) { invoke.reject(error.message ?: "The selected file could not be copied.", "attachment") }
        }
    }

    fun folderPicked(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            invoke.resolve(JSObject())
            return
        }
        worker.execute {
            try { invoke.resolve(folder.grant(uri)) }
            catch (error: Exception) { invoke.reject(error.message ?: "The folder could not be opened.", "folder") }
        }
    }

    fun backupFolderPicked(invoke: Invoke, result: ActivityResult, backupWorker: Executor) {
        backupWorker.execute {
            try {
                val args = invoke.parseArgs(DavArgs::class.java)
                val uri = result.data?.data?.takeIf { result.resultCode == Activity.RESULT_OK }
                val output = when (args.action) {
                    "backup_create" -> if (uri == null) JSObject() else {
                        val source = folder.saved()?.takeIf { it.toString() == args.expected }
                            ?: error("The active collection changed. Open Backup and restore again.")
                        collectionBackup.create(source, uri) { folder.saved() == source }
                    }
                    "backup_choose_source" -> if (uri == null) collectionBackup.resetRestore() else collectionBackup.chooseSource(uri)
                    "backup_choose_restore_destination" -> if (uri == null) collectionBackup.cancelDestination()
                        else collectionBackup.chooseDestination(uri, folder.saved())
                    else -> error("Unknown backup folder picker.")
                }
                invoke.resolve(output)
            } catch (error: Exception) {
                invoke.reject(error.message ?: "The backup folder could not be opened.", "backup")
            }
        }
    }

    fun pickAttachment(invoke: Invoke) {
        activity.runOnUiThread {
            try {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE)
                launch(invoke, intent, "attachmentPicked")
            } catch (error: Exception) {
                invoke.reject(error.message ?: "The file picker could not be opened.", "attachment")
            }
        }
    }

    fun pickFolder(invoke: Invoke) {
        activity.runOnUiThread {
            try {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
                )
                launch(invoke, intent, "folderPicked")
            } catch (error: Exception) {
                invoke.reject(error.message ?: "The folder picker could not be opened.", "folder")
            }
        }
    }

    fun pickBackup(invoke: Invoke, args: DavArgs) {
        activity.runOnUiThread {
            try {
                val readOnly = args.action == "backup_choose_source"
                val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or (if (readOnly) 0 else Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                // This grant belongs to the backup dialog. It never replaces the saved collection grant.
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(flags)
                launch(invoke, intent, "backupFolderPicked")
            } catch (error: Exception) {
                invoke.reject(error.message ?: "The folder picker could not be opened.", "backup")
            }
        }
    }
}
