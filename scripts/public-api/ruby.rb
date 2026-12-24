# frozen_string_literal: true

# Prints the public surface of the Ruby gem, one item per line. It loads the gem and
# reads it by reflection, so where a definition lives does not change the output.

ENV["BUNDLE_GEMFILE"] = File.expand_path("../../packages/ruby/Gemfile", __dir__)
require "bundler"
require "ripper"
require_relative "ruby_live"

PACKAGE = File.realpath(File.dirname(ENV.fetch("BUNDLE_GEMFILE")))
LIBRARY = File.join(PACKAGE, "lib")

# Written by a scheduled job: only the names, the types and the fields of a row are recorded.
CATALOG_MODULES = %w[Tokens TokenCatalogData TokenChainIDs TokenCatalog Dexes Pools DexCatalogData DexChainIDs
                     DexCatalog TokenRankingsData TokenRankings].map { |name| "ERPC::#{name}" }.freeze
# These change with a release or with the data, and say nothing about the interface.
GENERATED_VALUE = /\A(?:VERSION|\w+_CONTENT_DIGEST|\w+_AS_OF_DATE)\z/.freeze
LONGEST_VALUE = 200 # A longer string is a JSON document.
LONGEST_SIGNATURE = 160 # A longer signature is printed with one line per keyword.

# Loads the gem with the dependencies its gemspec accepts. `bundler/setup` is not used,
# because it rewrites Gemfile.lock when the version of the gem has changed.
def load_gem
  Bundler.configure
  specification = Gem::Specification.load(File.join(PACKAGE, "erpc-sdk.gemspec")) || raise("the gemspec is not valid")
  # `bundle exec` brings its own `gem`, which reads a range only as text.
  specification.runtime_dependencies.each { |dependency| gem(dependency.name, *dependency.requirement.as_list) }
  $LOAD_PATH.unshift(LIBRARY)
  require "erpc_sdk"
end

# The name Ruby gave the module, even if the module defines `name` itself.
def real_name(mod) = Module.instance_method(:name).bind(mod).call

# A module without a name is taken for the gem's: `Struct.new` makes such a superclass.
def gem_module?(mod)
  name = real_name(mod)
  name.nil? || name == "ERPC" || name.start_with?("ERPC::")
end

# The gem's own part of what the module includes and inherits, and the module itself.
def gem_ancestors(mod)
  mod.ancestors.take_while { |ancestor| gem_module?(ancestor) || !ancestor.is_a?(Class) }.select { |ancestor| gem_module?(ancestor) }
end

# The source text of the default values in a `def`. Reflection does not give them.
module Defaults
  DEPTH = { on_lparen: 1, on_lbracket: 1, on_lbrace: 1, on_tlambeg: 1, on_embexpr_beg: 1,
            on_rparen: -1, on_rbracket: -1, on_rbrace: -1, on_embexpr_end: -1 }.freeze
  LAYOUT = %i[on_sp on_nl on_ignored_nl on_comment].freeze
  TOKENS = Hash.new { |files, file| files[file] = Ripper.lex(File.read(file, encoding: "UTF-8")) }

  def self.of(method)
    file, line = method.source_location
    return {} unless file && File.file?(file)

    from_def = TOKENS[file].drop_while { |(row, _), type, text| row < line || type != :on_kw || text != "def" }
    head = from_def.take_while { |(row, _), type, _| row == line && type != :on_lparen }
    parameters(from_def.drop(head.length + 1)).to_h do |text|
      name, value = text.match(/\A(\w+)(?::| =) ?(.*)\z/m)&.captures
      [name&.to_sym, value]
    end
  end

  # The text of each parameter, from the tokens that follow the opening parenthesis.
  def self.parameters(tokens)
    depth = 1
    found = [+""]
    tokens.each do |_, type, text|
      depth += DEPTH.fetch(type, 0)
      break if depth.zero?

      depth == 1 && type == :on_comma ? found << +"" : found.last << (LAYOUT.include?(type) ? " " : text)
    end
    found.map { |text| text.squeeze(" ").strip }
  end
end

# Collects the lines. `@paths` maps each public module of the gem to the names a user can write.
class Surface
  attr_reader :lines

  def initialize
    @lines = []
    @paths = {}
    collect_paths("ERPC", ERPC)
  end

  def describe
    @paths.each_key { |mod| describe_module(mod) }
    describe_changes_outside
    # The files that a program can require by name. A file in a deeper directory is a part of one of these.
    Dir.glob("{*,erpc_sdk/*}.rb", base: LIBRARY).each { |file| add("require #{file.delete_suffix('.rb').dump}") }
  end

  def add(line) = @lines << line

  def type(value)
    mod = value.is_a?(Module) ? value : value.class
    plain = { NilClass => "nil", TrueClass => "Boolean", FalseClass => "Boolean" }[mod]
    plain || path(mod) || (gem_module?(mod) ? "~#{real_name(mod).to_s.split('::').last}" : real_name(mod))
  end

  private

  def collect_paths(name, mod)
    return @paths[mod] << name if @paths.key?(mod)

    @paths[mod] = [name]
    constants(mod).each do |constant, value|
      collect_paths("#{name}::#{constant}", value) if value.is_a?(Module) && gem_module?(value)
    end
  end

  # The name to print for a module: its own if a user can write it, else the shortest one that works.
  def path(mod)
    known = @paths[mod]
    known && (known.include?(real_name(mod)) ? real_name(mod) : known.min_by { |name| [name.length, name] })
  end

  # The public constants of the module, with those of what it includes and inherits.
  def constants(mod)
    gem_ancestors(mod).each_with_object({}) do |ancestor, found|
      ancestor.constants(false).each { |name| found[name] = ancestor.const_get(name, false) unless found.key?(name) }
    end
  end

  def describe_module(mod)
    add("#{path(mod)} #{mod.class.name.downcase}")
    describe_ancestors(mod)
    constants(mod).each { |name, value| describe_constant(mod, name, value) }
    describe_constructor(mod) if mod.is_a?(Class)
    singleton_methods_of(mod).each { |method| describe_method("#{path(mod)}.", method) }
    # `method_missing` is a hook of Ruby: the calls it answers are listed under the client.
    (mod.public_instance_methods - %i[method_missing]).map { |name| mod.instance_method(name) }.each do |method|
      describe_method("#{path(mod)}#", method) if gem_ancestors(mod).include?(method.owner)
    end
  end

  # The first class that is not the gem's ends the list: what follows belongs to Ruby.
  def describe_ancestors(mod)
    outside = mod.ancestors.find { |ancestor| ancestor.is_a?(Class) && !gem_module?(ancestor) }
    own = mod.ancestors.take_while { |ancestor| ancestor != outside } - [mod]
    own << outside unless outside.nil? || outside == Object
    { "<" => own, "extends" => mod.singleton_class.included_modules - Class.included_modules }.each do |relation, others|
      others.each { |other| add("#{path(mod)} #{relation} #{type(other)}") if path(other) || !gem_module?(other) }
    end
  end

  def describe_constant(mod, name, value)
    full = "#{path(mod)}::#{name}"
    if value.is_a?(Module)
      add("#{full} = #{type(value)}") unless full == path(value)
    elsif CATALOG_MODULES.include?(path(mod)) || name.match?(GENERATED_VALUE)
      add("#{full}: #{type(value)}")
      value.grep(Hash).flat_map(&:keys).uniq.each { |field| add("#{full}[] has #{literal(field)}") } if value.is_a?(Array)
    else
      describe_value(full, value)
    end
  end

  def describe_value(full, value)
    text = literal(value)
    listed = text && value.is_a?(Enumerable)
    return add("#{full} = #{text}") if text && !listed && text.length <= LONGEST_VALUE

    add("#{full}: #{type(value)}")
    return unless listed

    value.each { |key, item| add("#{full}[#{literal(key)}] = #{literal(item)}") } if value.is_a?(Hash)
    value.each { |item| add("#{full} includes #{literal(item)}") } if value.is_a?(Array)
  end

  # The text of plain data, or nil if a part of it is something else. `inspect` is not used
  # for a Hash, because Ruby 3.4 changed it.
  def literal(value)
    case value
    when String then value.dump
    when Symbol, Integer, Float, true, false, nil then value.inspect
    when Array
      items = value.map { |item| literal(item) }
      "[#{items.join(', ')}]" if items.all?
    when Hash
      items = value.map { |key, item| [literal(key), literal(item)] }
      "{#{items.map { |pair| pair.join(' => ') }.join(', ')}}" if items.flatten.all?
    end
  end

  def describe_constructor(mod)
    add("#{path(mod)}.members = #{literal(mod.members)}") if mod < Struct
    return unless mod.respond_to?(:new)

    constructor = mod.instance_method(:initialize)
    if gem_module?(constructor.owner)
      add_signature("#{path(mod)}.new", constructor)
    elsif mod < Struct
      add("#{path(mod)}.new takes the members #{mod.keyword_init? ? 'by name' : 'in order'}")
    end
  end

  # What Ruby itself gives to every Struct is left out.
  def singleton_methods_of(mod)
    provided = mod.is_a?(Class) && mod < Struct ? Struct.new(:field).singleton_methods(false) : []
    holders = gem_ancestors(mod).map(&:singleton_class)
    mod.singleton_methods.map { |name| mod.method(name) }.select do |method|
      own = holders.include?(method.owner) || (real_name(method.owner) && gem_module?(method.owner))
      own && !(method.source_location.nil? && provided.include?(method.name))
    end
  end

  # The value of a writer has no name a user can see.
  def describe_method(prefix, method)
    method.name.match?(/\A\w+=\z/) ? add("#{prefix}#{method.name}(value)") : add_signature("#{prefix}#{method.name}", method)
  end

  # The order of keywords has no meaning, the order of the other parameters has.
  def add_signature(name, method)
    defaults = Defaults.of(method)
    groups = method.parameters.group_by { |kind, _| { keyreq: 1, key: 2, keyrest: 3, nokey: 3, block: 3 }.fetch(kind, 0) }
    [1, 2].each { |group| groups[group]&.sort_by!(&:last) }
    before, required, optional, after = [0, 1, 2, 3].map do |group|
      groups.fetch(group, []).map { |kind, key| parameter(kind, key, defaults[key], method.owner) }
    end
    keywords = required + optional
    line = "#{name}(#{(before + keywords + after).join(', ')})".delete_suffix("()")
    return add(line) if line.length <= LONGEST_SIGNATURE || keywords.empty?

    add("#{name}(#{(before + ['...'] + after).join(', ')})")
    keywords.each { |keyword| add("#{name}(... #{keyword})") }
  end

  def parameter(kind, name, default, owner)
    name = nil if %i[* ** &].include?(name)
    case kind
    when :req then (name || "_").to_s
    when :opt then "#{name} = #{resolve(default, owner)}"
    when :key then "#{name}: #{resolve(default, owner)}"
    when :keyreq then "#{name}:"
    else "#{{ rest: '*', keyrest: '**', nokey: '**nil', block: '&' }.fetch(kind)}#{name}"
    end
  end

  # A default that is a constant is printed by its value, because the constant may be private or may move.
  def resolve(default, owner)
    return default || "<unknown>" unless default.to_s.match?(/\A[A-Z]\w*(?:::[A-Z]\w*)*\z/)

    first, *rest = default.split("::")
    value = rest.reduce(lexical_holder(owner, first).const_get(first)) { |mod, name| mod.const_get(name) }
    literal(value) || (value.is_a?(Module) ? type(value) : "~#{default.split('::').last}")
  end

  # The module in which Ruby finds the constant, seen from a method of `owner`.
  def lexical_holder(owner, name)
    owner = ObjectSpace.each_object(owner).find { |mod| mod.singleton_class == owner } if owner.singleton_class?
    parts = real_name(owner).to_s.split("::")
    nesting = parts.length.downto(1).map { |length| Object.const_get(parts.take(length).join("::")) }
    (nesting + owner.ancestors).find { |mod| mod.const_defined?(name, false) } || Object
  end

  # Methods, constants and mixins that the gem adds to classes that are not its own.
  def describe_changes_outside
    ObjectSpace.each_object(Module).to_a.each do |mod|
      name = real_name(mod)
      next if name.nil? || gem_module?(mod)

      { "#" => mod, "." => mod.singleton_class }.each do |separator, holder|
        methods = (holder.instance_methods(false) + holder.private_instance_methods(false)).map { |method| holder.instance_method(method) }
        methods.each { |method| describe_method("#{name}#{separator}", method) if from_library?(method.source_location) }
        holder.included_modules.each { |mixin| add("#{name}#{separator} includes #{type(mixin)}") if real_name(mixin) && gem_module?(mixin) }
      end
      added = Module.instance_method(:constants).bind(mod).call(false).select { |constant| from_library?(mod.const_source_location(constant, false)) }
      (added - [:ERPC]).each { |constant| describe_value("#{name}::#{constant}".delete_prefix("Object::"), mod.const_get(constant, false)) }
    end
  end

  def from_library?(location) = location&.first.to_s.start_with?("#{LIBRARY}/")
end

begin
  output = $stdout.dup
  # Nothing but the surface may reach the output.
  $stdout.reopen($stderr)
  load_gem
  surface = Surface.new
  surface.describe
  LiveSurface.new(surface).describe
  output.binmode.write(surface.lines.uniq.sort.join("\n"), "\n")
rescue StandardError, ScriptError => error
  abort("The Ruby surface cannot be read: #{error.message.lines.first&.strip} (#{error.class})")
end
