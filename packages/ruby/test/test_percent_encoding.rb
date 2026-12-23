# frozen_string_literal: true

require_relative "test_helper"

class PercentEncodingTest < Minitest::Test
  def test_only_unreserved_characters_stay_as_they_are
    every_byte = (0..255).map(&:chr).join
    kept = [*"A".."Z", *"a".."z", *"0".."9", "-", ".", "_", "~"]
    expected = (0..255).map { |byte| kept.include?(byte.chr) ? byte.chr : format("%%%02X", byte) }.join
    encoded = ERPC.const_get(:PercentEncoding, true).encode(every_byte)
    assert_equal [expected, Encoding::UTF_8], [encoded, encoded.encoding]
  end
end
