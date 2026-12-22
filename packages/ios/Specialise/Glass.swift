import SwiftUI

// Liquid Glass on iOS 26, frosted material on iOS 18, solid cards under Reduce Transparency.

private struct GlassSurface<Outline: InsettableShape>: ViewModifier {
  let shape: Outline
  let tint: Color?
  let interactive: Bool
  @Environment(\.accessibilityReduceTransparency) private var solid

  func body(content: Content) -> some View {
    if solid {
      content
        .background { ZStack { shape.fill(Theme.card); if let tint { shape.fill(tint) } } }
        .overlay(shape.strokeBorder(Theme.line).allowsHitTesting(false))
    } else if #available(iOS 26.0, *) {
      content.glassEffect(Glass.regular.tint(tint).interactive(interactive), in: shape)
    } else {
      content
        .background { ZStack { shape.fill(.ultraThinMaterial); if let tint { shape.fill(tint) } } }
        .overlay(Specular(shape: shape))
    }
  }
}

/// A hairline edge with light catching the top of it.
private struct Specular<Outline: InsettableShape>: View {
  let shape: Outline
  var body: some View {
    ZStack {
      shape.strokeBorder(Theme.line)
      shape.strokeBorder(LinearGradient(colors: [.white.opacity(0.28), .white.opacity(0)], startPoint: .top, endPoint: .center))
    }
    .allowsHitTesting(false)
  }
}

private struct GlassButton: ViewModifier {
  let prominent: Bool
  let radius: CGFloat
  @Environment(\.accessibilityReduceTransparency) private var solid

  func body(content: Content) -> some View {
    let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
    if #available(iOS 26.0, *), !solid {
      if prominent {
        content.buttonStyle(.glassProminent).buttonBorderShape(.roundedRectangle(radius: radius))
      } else {
        content.buttonStyle(.glass).buttonBorderShape(.roundedRectangle(radius: radius))
      }
    } else if prominent {
      content.buttonStyle(.borderedProminent).buttonBorderShape(.roundedRectangle(radius: radius))
        .overlay { if !solid { Specular(shape: shape) } }
    } else {
      content.buttonStyle(.bordered).buttonBorderShape(.roundedRectangle(radius: radius)).tint(.white)
        .background { if solid { shape.fill(Theme.card) } else { shape.fill(.ultraThinMaterial) } }
        .overlay { if !solid { Specular(shape: shape) } }
    }
  }
}

/// Glass that sits close together is sampled and drawn as one group.
struct GlassGroup<Content: View>: View {
  /// How near two shapes must be before they flow into each other.
  var spacing: CGFloat = 0
  @ViewBuilder var content: Content

  var body: some View {
    if #available(iOS 26.0, *) {
      GlassEffectContainer(spacing: spacing) { content }
    } else {
      content
    }
  }
}

extension View {
  func glassSurface(in shape: some InsettableShape, tint: Color? = nil, interactive: Bool = false) -> some View {
    modifier(GlassSurface(shape: shape, tint: tint, interactive: interactive))
  }

  func glassCard(cornerRadius: CGFloat, tint: Color? = nil) -> some View {
    glassSurface(in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous), tint: tint)
  }

  func glassPill(tint: Color? = nil, interactive: Bool = false) -> some View {
    glassSurface(in: Capsule(), tint: tint, interactive: interactive)
  }

  func glassButton(prominent: Bool = false, radius: CGFloat = 14) -> some View {
    modifier(GlassButton(prominent: prominent, radius: radius))
  }

  /// Lets one glass shape flow into the next inside a GlassGroup.
  @ViewBuilder func glassMorphID(_ id: String, in namespace: Namespace.ID) -> some View {
    if #available(iOS 26.0, *) { glassEffectID(id, in: namespace) } else { self }
  }
}
