package sh.delo.holocene.replyplayer

/** No authority transport or enrollment is installed. Never admit bare object keys. */
internal object ReplyAdmission {
    fun available(): Boolean = false
}
